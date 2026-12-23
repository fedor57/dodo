// "Wake my assistant": people connect their own assistant (a Claude cloud task with an API trigger),
// and dodo starts it when they send a request to the secretary or reply in one. dodo runs no model:
// it only says "something is waiting"; the assistant reads and answers through the MCP.
//
// Each start is a new session on the person's own plan, so starts are few:
// - while an assistant works, nothing more is started. What arrives meanwhile waits: the run may
//   pick it up itself (it reads the request), otherwise the next start does.
// dodo can't see the session, only what it does here: a run is over when all its requests are
// closed or wait for a person, or after `giveUp`. Its calls to the MCP are shown as live steps.
//
// URL and token are kept in assistants.json next to the config (git-ignored, mode 600), are never
// logged and never sent to a browser. The rest is in memory: a restart forgets waiting starts.
import fs from 'node:fs';
import { fail } from './errors.ts';
import type { AssistantInfo, AssistantStatus } from '../shared/types.ts';

interface Account { url: string; token: string; connected: string }
interface Run {
  refs: Set<string>;
  url: string | null;
  since: string;
  /** the request read last: the steps belong to it (null: none yet, or between two) */
  current: string | null;
  step: string | null;
  /** tool calls under way; none: the assistant is thinking (or using something other than dodo) */
  calls: number;
}
export interface AssistantOptions { fetch?: typeof fetch; delay?: number; grace?: number; giveUp?: number }

/** A request: "<space>/<number>". */
export const refOf = (space: string, n: number): string => `${space}/${n}`;

// Only Claude's own endpoint: the server never calls an address a user made up.
const FIRE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/\w+\/fire$/;
const SESSION_URL = /^https:\/\/claude\.ai\/[\w/-]+$/;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Everyone's assistants: only hands each person their own (identity.ts asks once per sign-in). */
export class Assistants {
  private file: string;
  private people = new Map<string, Assistant>(); // email (lower case) -> their assistant
  private o: AssistantOptions;

  constructor(file: string, o: AssistantOptions = {}) {
    this.file = file;
    this.o = o;
    let text: string;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return; } // nobody connected one yet
    const j: unknown = JSON.parse(text);
    for (const [email, a] of Object.entries(isObj(j) ? j : {})) {
      if (isObj(a) && typeof a.url === 'string' && FIRE_URL.test(a.url) && typeof a.token === 'string') this.add(email.toLowerCase(), { url: a.url, token: a.token, connected: String(a.connected || '') });
    }
  }

  of(email: string): Assistant { return this.people.get(email.toLowerCase()) ?? this.add(email.toLowerCase(), null); }

  private add(key: string, account: Account | null): Assistant {
    const a = new Assistant(account, () => this.save(), this.o);
    this.people.set(key, a);
    return a;
  }

  private save(): void {
    const tmp = this.file + '.tmp';
    const accounts = Object.fromEntries([...this.people].flatMap(([email, a]) => { const x = a.toSave(); return x ? [[email, x]] : []; }));
    fs.writeFileSync(tmp, JSON.stringify(accounts, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}

/** One person's assistant: its account, and what it does about this person's requests. */
export class Assistant {
  #account: Account | null;
  #save: () => void;
  private fetch: typeof fetch;
  private delay: number;
  private grace: number;
  private giveUp: number;
  /** requests waiting for a start */
  private pending = new Set<string>();
  private run: Run | null = null;
  /** requests whose start failed, or whose run did not finish them */
  private trouble = new Map<string, AssistantStatus>();
  /** requests with a reply that no agent has read yet */
  private unread = new Set<string>();
  private startTimer: NodeJS.Timeout | undefined;
  private endTimer: NodeJS.Timeout | undefined;
  private lateTimer: NodeJS.Timeout | undefined;

  constructor(account: Account | null, save: () => void, { fetch: f = fetch, delay = 0, grace = 15000, giveUp = 10 * 60000 }: AssistantOptions = {}) {
    this.#account = account; this.#save = save;
    this.fetch = f; this.delay = delay; this.grace = grace; this.giveUp = giveUp;
  }

  /** For assistants.json only. */
  toSave(): Account | null { return this.#account; }

  info(): AssistantInfo { return this.#account ? { connected: true, since: this.#account.connected } : { connected: false }; }

  connect(url: unknown, token: unknown): void {
    const u = String(url || '').trim(), t = String(token || '').trim();
    if (!FIRE_URL.test(u)) fail(400, 'That is not a Claude fire URL: it looks like https://api.anthropic.com/v1/claude_code/routines/trig_.../fire');
    if (!/^[\w-]{20,500}$/.test(t)) fail(400, 'That does not look like a token: it starts with sk-ant-');
    this.#account = { url: u, token: t, connected: new Date().toISOString() };
    this.#save();
  }

  disconnect(): void {
    clearTimeout(this.startTimer); clearTimeout(this.endTimer); clearTimeout(this.lateTimer);
    this.pending = new Set(); this.trouble = new Map(); this.run = null;
    if (!this.#account) return;
    this.#account = null;
    this.#save();
  }

  /** What it is doing about a request. */
  status(ref: string): AssistantStatus | undefined {
    if (this.run?.refs.has(ref)) {
      const r = this.run, here = !r.current || r.current === ref;
      return { status: 'working', since: r.since, ...(r.url ? { url: r.url } : {}), ...(!here ? { step: 'Next in line' } : r.step ? { step: r.step, ...(r.calls ? {} : { thinking: true }) } : {}) };
    }
    if (this.pending.has(ref)) return { status: 'queued' };
    return this.trouble.get(ref);
  }

  /** Something new from the person: start it soon (`now`: without the wait). */
  wake(ref: string, { now = false } = {}): void {
    if (!this.#account) return;
    this.trouble.delete(ref);
    this.pending.add(ref);
    if (!this.run) this.startIn(now ? 0 : this.delay);
  }

  /** Is a run that dodo started working now? */
  running(): boolean { return !!this.run; }

  /** The person's agent calls a tool; the returned function ends the step (`done`: how to put it now).
   * Without a run nothing is recorded. */
  step(text: string): (done: string | null) => void {
    const run = this.run;
    if (!run) return () => {};
    run.step = text;
    run.calls++;
    return done => { run.calls--; if (done) run.step = done; };
  }

  /** The agent was told that nothing else waits: the run is over now, not after `grace`. */
  finished(): void { if (this.run && !this.run.refs.size) this.end(); }

  /** The person replied: until an agent reads the thread, the request can't be finished. */
  replied(ref: string): void { this.unread.add(ref); }
  isUnread(ref: string): boolean { return this.unread.has(ref); }

  /** An agent read the request's thread. The run takes it over. */
  read(ref: string): void {
    this.unread.delete(ref);
    if (!this.run) return;
    if (this.pending.delete(ref)) { this.run.refs.add(ref); clearTimeout(this.endTimer); }
    if (this.run.refs.has(ref)) this.run.current = ref;
  }

  /** An agent closed the request or asked a question. With an unread reply it stays to be done. */
  handled(ref: string): void {
    if (!this.unread.has(ref)) { this.pending.delete(ref); this.trouble.delete(ref); }
    if (!this.run?.refs.delete(ref)) return;
    if (this.run.current === ref) this.run.current = null;
    if (!this.run.refs.size) this.endSoon();
  }

  private startIn(ms: number): void {
    clearTimeout(this.startTimer);
    this.startTimer = setTimeout(() => void this.start(), ms);
    this.startTimer.unref();
  }

  // The run did all it had; give it a moment to look for more before another may start.
  private endSoon(): void {
    clearTimeout(this.endTimer);
    this.endTimer = setTimeout(() => this.end(), this.grace);
    this.endTimer.unref();
  }

  private end(): void {
    clearTimeout(this.endTimer);
    clearTimeout(this.lateTimer);
    this.run = null;
    if (this.pending.size) this.startIn(0);
  }

  private async start(): Promise<void> {
    const a = this.#account;
    if (!a || this.run || !this.pending.size) return;
    const run: Run = { refs: this.pending, url: null, since: new Date().toISOString(), current: null, step: null, calls: 0 };
    this.run = run;
    this.pending = new Set();
    try {
      run.url = await this.fire(a);
    } catch (e) {
      const error = (e as Error).message;
      console.error('assistant:', error);
      if (this.run !== run) return; // disconnected meanwhile
      for (const ref of run.refs) this.trouble.set(ref, { status: 'failed', error });
      this.end();
      return;
    }
    if (this.run !== run || !run.refs.size) return; // done already
    this.lateTimer = setTimeout(() => {
      for (const ref of run.refs) this.trouble.set(ref, { status: 'late', ...(run.url ? { url: run.url } : {}) });
      this.end();
    }, this.giveUp);
    this.lateTimer.unref();
  }

  // One start = one session, and there is no way to ask twice for the same one: never retried here.
  private async fire(a: Account): Promise<string | null> {
    let res: Response;
    try {
      res = await this.fetch(a.url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { authorization: `Bearer ${a.token}`, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'experimental-cc-routine-2026-04-01', 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'dodo: a request is waiting' }),
      });
    } catch { throw new Error('No answer from Claude. It may have started anyway: check before trying again.'); }
    if (res.status === 401 || res.status === 403) throw new Error('Claude refused the token. Connect Claude again with a new one.');
    if (res.status === 404) throw new Error('Claude does not know this task any more. Connect Claude again.');
    if (res.status === 429) throw new Error('Claude is at its limit of starts for now. Try again later.');
    if (!res.ok) throw new Error(`Claude could not start (error ${res.status}).`);
    const j: unknown = await res.json().catch(() => null);
    const url = isObj(j) ? j.claude_code_session_url : null;
    return typeof url === 'string' && SESSION_URL.test(url) ? url : null;
  }
}
