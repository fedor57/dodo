// A Space = a git working copy of a Space repo in storage format v3 (docs/storage-format.md).
// The server keeps the parsed files in memory, writes through small commits (one per change)
// and syncs with the remote (pull --rebase, push; on conflicts the newer commit wins per file).
import { execFile, type ExecFileOptions } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseProject, parseSpace, rewriteLinks, uniqueSlug, stampToIso } from './format.ts';
import { parseTask } from './kinds/task.ts';
import { parsePlan, lineContext } from './kinds/plan.ts';
import { parseGoal, GOALS } from './kinds/goal.ts';
import { parseMessage, MESSAGES } from './kinds/message.ts';
import { parseEvent, EVENTS } from './kinds/event.ts';
import { parseBoard, BOARDS } from './kinds/board.ts';
import { linkName } from '../shared/lines.ts';
import { periodKind } from '../shared/rhythm.ts';
import { IssueRepo } from './github.ts';
import { nowIso } from '../shared/model.ts';
import type { Problem, Role, SyncState, TaskChange } from '../shared/types.ts';
import type { Actor, BoardFile, Config, EventFile, GoalFile, MessageFile, PlanFile, Project, SpaceConfig, SpaceData, SpaceFile, Task } from './types.ts';

export type TokenFor = (repo: string) => Promise<string | null>;
export interface SpaceOptions { gitAuthor?: { name: string; email: string } | undefined; tokenFor?: TokenFor | null | undefined }
type Dirent = import('node:fs').Dirent;
/** An error from a failed git command: execFile's error with the command's stderr. */
type GitError = Error & { stderr?: string };

const run = promisify(execFile);
// File and folder names that become ids: letters, digits, "-", "_", "." (not first). Anything
// else (quotes, spaces, "<", ...) is skipped and reported, so ids are safe in URLs and HTML.
export const SAFE_NAME = /^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u;
export const ROOTS = ['inbox', 'projects'];

// ---------- sync problems in the log ----------
// A failing sync repeats: with the Mac asleep or off the network every Space fails every time, which
// used to fill the log with the same lines for hours. A problem is logged when it appears, then at
// most once an hour while it lasts, and once more when it is over, with how long it took and how
// many attempts it cost. Being unreachable is one problem for all Spaces (the network is down, not
// the repo); anything else (no access, a rejected push) is a problem of its own Space.
const UNREACHABLE = /could not resolve host|could not connect|connection (refused|reset|timed out)|operation timed out|network is (down|unreachable)|failed to connect|temporary failure in name resolution|proxy/i;
const HOUR = 3600_000;
interface SyncTrouble { text: string; since: number; count: number; spaces: Set<string>; logged: number }
const troubles = new Map<string, SyncTrouble>();
/** "12 min", "5 h 12 min" */
const lasted = (ms: number): string => (ms < HOUR ? `${Math.round(ms / 60000)} min` : `${Math.floor(ms / HOUR)} h ${Math.round((ms % HOUR) / 60000)} min`);
const troubleKey = (id: string, error: string): string => (UNREACHABLE.test(error) ? 'unreachable' : `${id}: ${error}`);

/** Log a failed sync, unless the same problem is already standing (then count it). */
export function logSyncFailure(id: string, error: string, now = Date.now()): void {
  const key = troubleKey(id, error);
  const t = troubles.get(key);
  if (!t) {
    troubles.set(key, { text: error, since: now, count: 1, spaces: new Set([id]), logged: now });
    console.error(`[${id}] sync failed: ${error}`);
    return;
  }
  t.count++;
  t.spaces.add(id);
  if (now - t.logged >= HOUR) {
    t.logged = now;
    console.error(`[${[...t.spaces].join(', ')}] sync still failing after ${lasted(now - t.since)}, ${t.count} attempts: ${t.text}`);
  }
}

/** Log a sync that worked, if it ends a problem: how long it lasted and what it was. */
export function logSyncOk(id: string, now = Date.now()): void {
  for (const [key, t] of troubles) {
    if (key !== 'unreachable' && !key.startsWith(`${id}: `)) continue;
    troubles.delete(key);
    console.log(`[${[...t.spaces].join(', ')}] sync works again after ${lasted(now - t.since)} and ${t.count} failed attempts: ${t.text}`);
  }
}

/** A task or project that changed its path. */
export interface Move { from: string; to: string }

interface GitDates { created: string; updated: string }

export class Space {
  id: string;
  dir: string;
  repo: string | null;
  /** the requests in its repo; null without a repo or without GitHub access */
  issues: IssueRepo | null;
  gitAuthor: { name: string; email: string };
  /** a GitHub token for this Space's repo, and only that one */
  private token: () => Promise<string | null>;
  queue: Promise<unknown>;
  /** null until the first load succeeds (openSpaces skips a Space that never loads) */
  data!: SpaceData;
  version: number;
  sync: SyncState;
  problems: Problem[];
  pushTimer?: ReturnType<typeof setTimeout>;
  refreshing: Promise<void> | null = null;
  /** called after each commit (server/reminders.ts runs a pass soon after) */
  onCommit: (() => void) | null = null;
  /** every Space of the server (connectSpaces in goals.ts); only server/cross.ts decides which of them this one may read */
  others: Space[] = [];
  /** called after a commit that moved tasks or projects: links to them from other Spaces follow */
  onMoved: ((moves: Move[]) => Promise<void>) | null = null;

  constructor(cfg: SpaceConfig, { gitAuthor, tokenFor }: SpaceOptions = {}) {
    this.id = cfg.id;
    this.dir = path.resolve(cfg.path);
    this.repo = cfg.repo || null; // "owner/name" on GitHub, for issues
    this.gitAuthor = gitAuthor || { name: 'dodo-bot', email: 'dodo-bot@users.noreply.github.com' };
    const repo = this.repo;
    this.token = async () => (repo && tokenFor ? tokenFor(repo) : null);
    this.issues = repo && tokenFor ? new IssueRepo(repo) : null;
    this.queue = Promise.resolve();
    this.version = 0;
    this.sync = { lastPull: 0, error: null, pending: false };
    this.problems = []; // files that could not be loaded: [{file, message}]
  }

  // Serialize all git and file operations per Space.
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  // GitHub is reached only with the bot's token (a GitHub App installation token for this repo):
  // the host's own git credentials (keychain, gh) are switched off, so the server can never act
  // as the person who runs it.
  async git(args: string[], opts: ExecFileOptions = {}): Promise<string> {
    const pre = [
      '-c', `user.name=${this.gitAuthor.name}`, '-c', `user.email=${this.gitAuthor.email}`, '-c', 'core.quotepath=off',
      '-c', 'credential.helper=', '-c', 'credential.https://github.com.helper=',
    ];
    if (this.repo && ['fetch', 'push', 'pull', 'ls-remote'].includes(args[0])) { // a remote without "repo" gets no credentials at all
      const token = await this.token();
      if (!token) throw new Error(`no GitHub token for ${this.repo}: configure the GitHub App and install it on the repo`);
      pre.push('-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${Buffer.from('x-access-token:' + token).toString('base64')}`);
    }
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', SSH_ASKPASS: 'echo' };
    const { stdout } = await run('git', [...pre, ...args], { cwd: this.dir, maxBuffer: 64 << 20, env, ...opts, encoding: 'utf8' });
    return stdout.trim();
  }

  abs(rel: string): string { return path.join(this.dir, ...rel.split('/')); }

  async load(): Promise<this> {
    const exists = (f: string): Promise<boolean> => fs.access(this.abs(f)).then(() => true, () => false);
    if (!(await exists('space.yaml'))) throw new Error('no space.yaml');
    const readText = async (rel: string): Promise<string> => fs.readFile(this.abs(rel), 'utf8');
    const list = async (rel: string): Promise<Dirent[]> => fs.readdir(this.abs(rel), { withFileTypes: true }).catch(() => []);
    const projects: Project[] = [], tasks: Task[] = [], problems: Problem[] = [];
    let space: SpaceFile;
    try { space = parseSpace(await readText('space.yaml')); } catch (err) {
      if (!this.data) throw err; // keep the last good settings once loaded
      problems.push({ file: 'space.yaml', message: (err as Error).message });
      space = this.data.space;
    }
    const tz = space.timezone;

    // Tasks in a folder (a project folder or a sub-task folder), recursing into sub-task folders.
    const loadTasks = async (rel: string, project: string, parent: string | null, entries: Dirent[]): Promise<void> => {
      const dirs = new Set(entries.filter(e => e.isDirectory()).map(e => e.name));
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith('.yaml') || e.name === 'project.yaml') continue;
        const name = e.name.slice(0, -5);
        const p = `${rel}/${name}`;
        if (!SAFE_NAME.test(name)) { problems.push({ file: `${p}.yaml`, message: 'unsupported characters in the file name (use letters, digits and "-")' }); continue; }
        try {
          // created / updated are filled in below, once git history is read
          tasks.push({ ...parseTask(await readText(p + '.yaml'), p, tz), project, parent, created: '', updated: '' });
        } catch (err) { problems.push({ file: `${p}.yaml`, message: (err as Error).message }); continue; }
        if (dirs.has(name)) await loadTasks(p, project, p, await list(p));
      }
    };
    const loadProject = async (rel: string, parent: string | null, yaml: string): Promise<void> => {
      const readme = await readText(rel + '/README.md').catch(() => '');
      let file;
      try { file = parseProject(yaml, rel, readme, tz); } catch (err) { problems.push({ file: `${rel}/project.yaml`, message: (err as Error).message }); file = parseProject('', rel, readme, tz); }
      const p: Project = { ...file, parent };
      if (rel === 'inbox') p.inbox = true;
      projects.push(p);
      const entries = await list(rel);
      await loadTasks(rel, rel, null, entries);
      const taskNames = new Set(entries.filter(e => e.isFile() && e.name.endsWith('.yaml')).map(e => e.name.slice(0, -5)));
      for (const e of entries) {
        if (!e.isDirectory() || taskNames.has(e.name) || rel === 'inbox') continue;
        const sub = `${rel}/${e.name}`;
        if (!SAFE_NAME.test(e.name)) { problems.push({ file: `${sub}/`, message: 'unsupported characters in the folder name (use letters, digits and "-")' }); continue; }
        const y = await readText(sub + '/project.yaml').catch(() => null);
        if (y !== null) await loadProject(sub, rel, y);
      }
    };
    await loadProject('inbox', null, await readText('inbox/project.yaml').catch(() => ''));
    for (const e of await list('projects')) {
      if (!e.isDirectory()) continue;
      if (!SAFE_NAME.test(e.name)) { problems.push({ file: `projects/${e.name}/`, message: 'unsupported characters in the folder name (use letters, digits and "-")' }); continue; }
      const y = await readText(`projects/${e.name}/project.yaml`).catch(() => null);
      if (y !== null) await loadProject(`projects/${e.name}`, null, y);
    }

    // created / updated: from the file if written there (imports), otherwise from git history.
    const dates = await this.gitDates(tasks.map(t => t.path + '.yaml')).catch(() => new Map<string, GitDates>());
    for (const t of tasks) {
      let g = dates.get(t.path + '.yaml');
      if (!g) { // not committed yet
        const m = await fs.stat(this.abs(t.path + '.yaml')).then(st => st.mtime.toISOString().replace(/\.\d{3}Z$/, 'Z'), () => nowIso());
        g = { created: m, updated: m };
      }
      t.created = (t.createdFile && stampToIso(t.createdFile, tz)) || g.created;
      t.updated = (t.updatedFile && stampToIso(t.updatedFile, tz)) || g.updated;
    }
    // Plan files (plan/<period>.yaml).
    const plans = new Map<string, PlanFile>();
    const ctx = lineContext(space);
    for (const e of await list('plan')) {
      const period = e.name.replace(/\.yaml$/, '');
      if (!e.isFile() || !e.name.endsWith('.yaml')) continue;
      try { plans.set(period, parsePlan(await readText(`plan/${e.name}`), period, ctx)); } catch (err) { problems.push({ file: `plan/${e.name}`, message: (err as Error).message }); }
    }
    // Goals: goals/<name>.yaml.
    const goals = new Map<string, GoalFile>();
    for (const e of await list(GOALS)) {
      if (!e.isFile() || !e.name.endsWith('.yaml')) continue;
      const p = `${GOALS}/${e.name.slice(0, -5)}`;
      if (!SAFE_NAME.test(e.name.slice(0, -5))) { problems.push({ file: `${p}.yaml`, message: 'unsupported characters in the file name (use letters, digits and "-")' }); continue; }
      try { goals.set(p, parseGoal(await readText(p + '.yaml'), p)); } catch (err) { problems.push({ file: p + '.yaml', message: (err as Error).message }); }
    }
    // Messages: messages/<name>.yaml.
    const messages = new Map<string, MessageFile>();
    for (const e of await list(MESSAGES)) {
      if (!e.isFile() || !e.name.endsWith('.yaml')) continue;
      const p = `${MESSAGES}/${e.name.slice(0, -5)}`;
      try { messages.set(p, parseMessage(await readText(p + '.yaml'), p)); } catch (err) { problems.push({ file: p + '.yaml', message: (err as Error).message }); }
    }
    // Calendar events: sources/calendar/<calendar>/<name>.yaml (written by the calendar sync).
    const events = new Map<string, EventFile>();
    for (const c of await list(EVENTS)) {
      if (!c.isDirectory()) continue;
      for (const e of await list(`${EVENTS}/${c.name}`)) {
        if (!e.isFile() || !e.name.endsWith('.yaml')) continue;
        const p = `${EVENTS}/${c.name}/${e.name.slice(0, -5)}`;
        try { events.set(p, parseEvent(await readText(p + '.yaml'), p)); } catch (err) { problems.push({ file: p + '.yaml', message: (err as Error).message }); }
      }
    }
    // Boards: boards/<name>.yaml.
    const boards = new Map<string, BoardFile>();
    for (const e of await list(BOARDS)) {
      if (!e.isFile() || !e.name.endsWith('.yaml')) continue;
      const name = e.name.slice(0, -5);
      try { boards.set(name, parseBoard(await readText(`${BOARDS}/${e.name}`), name)); } catch (err) { problems.push({ file: `${BOARDS}/${e.name}`, message: (err as Error).message }); }
    }
    this.data = { space, projects, tasks, plans, goals, messages, events, boards };
    this.problems = problems;
    for (const x of problems) console.error(`[${this.id}] ${x.file}: ${x.message}`);
    this.version++;
    return this;
  }

  // One pass over the history of inbox/ and projects/: for each current file the date of the
  // commit that added it (following renames) and of the last commit that changed it.
  async gitDates(files: string[]): Promise<Map<string, GitDates>> {
    const out = new Map<string, GitDates>();
    const alias = new Map(files.map(f => [f, f])); // path at this point in history -> current path
    const log = await this.git(['log', '--format=%x00%aI', '--name-status', '-M', '--', 'inbox', 'projects']);
    for (const chunk of log.split('\0')) {
      const lines = chunk.split('\n').filter(Boolean);
      if (!lines.length) continue;
      const date = new Date(lines[0]!).toISOString().replace(/\.\d{3}Z$/, 'Z');
      for (const line of lines.slice(1)) {
        const [st = '', a = '', b = ''] = line.split('\t');
        const at = st[0] === 'R' || st[0] === 'C' ? b : a;
        const cur = alias.get(at);
        if (!cur || st[0] === 'D') continue;
        const d = out.get(cur) || { created: date, updated: date };
        d.created = date;
        out.set(cur, d);
        if (st[0] !== 'M') alias.delete(at); // added here: older history at this path is another file
        if (st[0] === 'R') alias.set(a, cur);
      }
    }
    return out;
  }

  async hasRemote(): Promise<boolean> {
    try { return !!(await this.git(['rev-parse', '--abbrev-ref', '@{u}'])); } catch { return false; }
  }

  // Run a change: fn(tx, data) writes / moves / removes files through tx. Everything it touched
  // is committed as one commit, then the model is reloaded. Returns fn's result. `message` may be a
  // function, called after fn (a message that counts what fn did).
  async change<T>(message: string | (() => string), actor: Actor | null, fn: (tx: Tx, data: SpaceData) => T | Promise<T>): Promise<T> {
    const moves: Move[] = [];
    const result = await this.commit(message, actor, fn, moves);
    // Outside this Space's queue: a change of another Space may be waiting for it. The change stands whatever happens here.
    if (moves.length) await this.onMoved?.(moves).catch(e => console.error(`[${this.id}] links from other Spaces: ${(e as Error).message}`));
    return result;
  }

  private commit<T>(message: string | (() => string), actor: Actor | null, fn: (tx: Tx, data: SpaceData) => T | Promise<T>, moves: Move[]): Promise<T> {
    return this.exclusive(async () => {
      const tx = new Tx(this);
      let result: T;
      let committed = false;
      try {
        result = await fn(tx, this.data);
        if (tx.touched.size) {
          const paths = [...tx.touched];
          const present: string[] = [], gone: string[] = [];
          for (const p of paths) (await tx.exists(p) ? present : gone).push(p);
          if (present.length) await this.git(['add', '-A', '--', ...present]);
          if (gone.length) await this.git(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...gone]);
          const staged = await this.git(['diff', '--cached', '--name-only']);
          if (staged) {
            // Trailers: the request (issue) the change belongs to, the agent that made it, the person.
            const trailers = [
              actor?.request && `Refs #${actor.request}`,
              actor?.client && `Via: ${actor.client}`,
              actor?.email && actor.email !== this.gitAuthor.email && `Co-authored-by: ${actor.name || actor.email} <${actor.email}>`,
            ].filter(Boolean);
            await this.git(['commit', '-q', '-m', (typeof message === 'function' ? message() : message) + (trailers.length ? '\n\n' + trailers.join('\n') : '')]);
            this.schedulePush();
            committed = true;
          }
        }
      } catch (e) {
        if (tx.touched.size) { // undo partial writes (and forget any model reloaded from them)
          await this.restore([...tx.touched]);
          await this.load().catch(() => {});
        }
        throw e;
      }
      if (tx.touched.size) await this.load();
      if (committed) { this.onCommit?.(); moves.push(...tx.moves); }
      return result;
    });
  }

  async restore(paths: string[]): Promise<void> {
    for (const p of paths) {
      await this.git(['reset', '-q', '--', p]).catch(() => {});
      await this.git(['checkout', '-q', 'HEAD', '--', p]).catch(() => {});
      await this.git(['clean', '-fdq', '--', p]).catch(() => {});
    }
    // Folders the change created (a new task's sub-task folder) are left empty: remove them,
    // or they keep the slug taken. rmdir refuses non-empty folders, which ends the walk.
    for (const p of paths) {
      for (let d = path.posix.dirname(p); d.includes('/'); d = path.posix.dirname(d)) {
        try { await fs.rmdir(this.abs(d)); } catch { break; }
      }
    }
  }

  // Commits that belong to a request (issue #n): "Refs #n" / "Closes #n" in the message. Oldest first.
  async commitsFor(n: number): Promise<{ sha: string; subject: string }[]> {
    const out = await this.git(['log', '--reverse', '-E', `--grep=^(Refs|Closes|Fixes) #${Number(n)}([^0-9]|$)`, '--format=%H%x09%s']).catch(() => '');
    return out ? out.split('\n').map(l => { const [sha = '', subject = ''] = l.split('\t'); return { sha, subject }; }) : [];
  }

  /** A task's changes, the newest first: when, what (the commit's subject), who, for which request, and
   * the changed lines of its file. Follows renames and moves. */
  async historyOf(taskPath: string, max = 20): Promise<TaskChange[]> {
    const out = await this.git(['log', '--follow', `-${max}`, '-p', '-U0', '--no-color', '--no-ext-diff', '--format=%x1e%cI%x1f%s%x1f%b%x1f', '--', `${taskPath}.yaml`]);
    const changes: TaskChange[] = [];
    for (const entry of out.split('\x1e').slice(1)) {
      const [at = '', subject = '', body = '', diff = ''] = entry.split('\x1f');
      const by = /^Co-authored-by: (.*?) </m.exec(body)?.[1], via = /^Via: (.+)$/m.exec(body)?.[1], request = /^Refs #(\d+)/m.exec(body)?.[1];
      // --follow takes a new file that looks like another one for its copy and goes on with that
      // one's history: the task was made here, and the lines compare it with the other.
      const copy = /^copy from /m.test(diff);
      const lines = copy ? '' : diff.split('\n').filter(l => /^[+-](?!\+\+ |-- )/.test(l)).join('\n');
      changes.push({ at, subject, ...(by ? { by } : {}), ...(via ? { via } : {}), ...(request ? { request: Number(request) } : {}), ...(lines ? { lines: lines.slice(0, 1500) } : {}) });
      if (copy) break;
    }
    return changes;
  }

  schedulePush(): void {
    this.sync.pending = true;
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => this.syncNow().catch(() => {}), 1500);
  }

  // pull --rebase, then push; if the rebase conflicts, merge with "newest file wins".
  syncNow(): Promise<void> {
    return this.exclusive(async () => {
      if (!(await this.hasRemote())) { this.sync.pending = false; return; }
      try {
        await this.git(['fetch', '-q']);
        const counts = await this.git(['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
        const [ahead = 0, behind = 0] = counts.split(/\s+/).map(Number);
        if (behind) {
          try {
            await this.git(['rebase', '-q', '--autostash', '@{u}']);
          } catch {
            await this.git(['rebase', '--abort']).catch(() => {});
            await this.mergeNewest();
          }
          await this.load();
        }
        if (ahead || behind) {
          for (let i = 0; i < 3; i++) {
            try { await this.git(['push', '-q']); break; } catch (e) {
              if (i === 2) throw e;
              await this.git(['fetch', '-q']);
              await this.mergeNewest();
              await this.load();
            }
          }
        }
        this.sync = { lastPull: Date.now(), error: null, pending: false };
        logSyncOk(this.id);
      } catch (e) {
        this.sync.error = String((e as GitError).stderr || (e as GitError).message).trim().slice(0, 500);
        logSyncFailure(this.id, this.sync.error);
      }
    });
  }

  // Merge upstream; for every conflicting file keep the side whose last commit to it is newer
  // (an edit beats a delete).
  async mergeNewest(): Promise<void> {
    try { await this.git(['merge', '-q', '--no-ff', '--no-commit', '@{u}']); } catch { /* conflicts handled below */ }
    const conflicted = (await this.git(['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean);
    const lastChange = async (ref: string, f: string): Promise<number> => Date.parse(await this.git(['log', '-1', '--format=%aI', ref, '--', f]).catch(() => '')) || 0;
    for (const f of conflicted) {
      const ours = await this.git(['show', `:2:${f}`]).catch(() => null);
      const theirs = await this.git(['show', `:3:${f}`]).catch(() => null);
      const pick = (ours === null ? theirs : theirs === null ? ours : (await lastChange('HEAD', f)) > (await lastChange('MERGE_HEAD', f)) ? ours : theirs)!; // a conflicted file exists on at least one side
      await fs.mkdir(path.dirname(this.abs(f)), { recursive: true });
      await fs.writeFile(this.abs(f), pick.endsWith('\n') ? pick : pick + '\n');
      await this.git(['add', '--', f]);
    }
    const merging = await fs.access(path.join(this.dir, '.git', 'MERGE_HEAD')).then(() => true, () => false);
    if (merging) await this.git(['commit', '-q', '--no-edit', '-m', conflicted.length ? `Merge concurrent changes (newest file wins: ${conflicted.join(', ')})` : 'Merge concurrent changes']);
  }

  // Pull if the last sync is older than maxAge ms (called on reads, cheap otherwise).
  maybeRefresh(maxAge = 30000): Promise<void> | null {
    if (Date.now() - this.sync.lastPull > maxAge && !this.refreshing) {
      this.refreshing = this.syncNow().finally(() => { this.refreshing = null; });
    }
    return this.refreshing;
  }

  roleOf(email: string | null | undefined): Role | null {
    const m = this.data.space.members.find(m => m.email?.toLowerCase() === email?.toLowerCase());
    return m ? m.role : null;
  }
}

// File operations of one change. Paths are repo-relative with "/".
export class Tx {
  s: Space;
  touched = new Set<string>();
  moves: Move[] = [];
  constructor(space: Space) { this.s = space; }

  exists(rel: string): Promise<boolean> { return fs.access(this.s.abs(rel)).then(() => true, () => false); }

  async write(rel: string, text: string): Promise<void> {
    await fs.mkdir(path.dirname(this.s.abs(rel)), { recursive: true });
    await fs.writeFile(this.s.abs(rel), text);
    this.touched.add(rel);
  }

  async remove(rel: string): Promise<void> {
    await fs.rm(this.s.abs(rel), { recursive: true, force: true });
    this.touched.add(rel);
  }

  async rename(from: string, to: string): Promise<void> {
    if (!(await this.exists(from))) return;
    await fs.mkdir(path.dirname(this.s.abs(to)), { recursive: true });
    await fs.rename(this.s.abs(from), this.s.abs(to));
    this.touched.add(from).add(to);
    await this.pruneEmpty(path.posix.dirname(from));
  }

  // Remove folders left empty by a move (subtask folders), but never a root.
  async pruneEmpty(rel: string): Promise<void> {
    while (rel && rel !== '.' && !['inbox', 'projects', 'archive'].includes(rel)) {
      const left = await fs.readdir(this.s.abs(rel)).catch(() => null);
      if (!left || left.length) return;
      await fs.rmdir(this.s.abs(rel)).catch(() => {});
      rel = path.posix.dirname(rel);
    }
  }

  // Free name for a task file in a folder: no task file, folder or reserved name with it.
  async freeSlug(folder: string, base: string, except: string | null = null): Promise<string> {
    const names = new Set((await fs.readdir(this.s.abs(folder)).catch(() => [])).map(n => n.replace(/\.yaml$/, '').toLowerCase()));
    if (except) names.delete(except.toLowerCase());
    return uniqueSlug(base, n => names.has(n.toLowerCase()));
  }

  // Move a task (file + subtask folder) or a project (folder) and rewrite links to it.
  async move(from: string, to: string, { project = false }: { project?: boolean } = {}): Promise<void> {
    if (from === to) return;
    if (project) await this.rename(from, to);
    else { await this.rename(from + '.yaml', to + '.yaml'); await this.rename(from, to); }
    await this.rewriteLinks(from, to);
  }

  async rewriteLinks(from: string, to: string): Promise<void> {
    if (/^(inbox|projects|archive|sources)\//.test(from)) this.moves.push({ from, to });
    const files = await this.s.git(['grep', '-l', '--untracked', '-F', '-e', `[[${from}`]).catch(() => '');
    for (const f of files.split('\n').filter(Boolean)) {
      const text = await this.read(f);
      if (text === null) continue;
      const next = rewriteLinks(text, from, to);
      if (next !== text) await this.write(f, next);
    }
    // Plan lines name items by path without "[[ ]]" and without "projects/".
    const name = linkName(from);
    const plans = await this.s.git(['grep', '-l', '--untracked', '-F', '-e', name, '--', 'plan']).catch(() => '');
    for (const f of plans.split('\n').filter(Boolean)) {
      const text = await this.read(f);
      if (text === null) continue;
      const next = rewritePlanTargets(text, name, linkName(to));
      if (next !== text) await this.write(f, next);
    }
  }

  read(rel: string): Promise<string | null> { return fs.readFile(this.s.abs(rel), 'utf8').catch(() => null); }
}

// In a plan file, point list items "- <old>..." (and "- <old>/...") at the new path.
export function rewritePlanTargets(text: string, from: string, to: string): string {
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A top-level project's name alone ("music") is no link: only what is under it is. As a list item it
  // is free text, or a goal's name in `goals:`.
  return text.replace(new RegExp(`^(\\s*-\\s+["']?)${esc}(?=${from.includes('/') ? '[\\s/"\']|$' : '/'})`, 'gm'), `$1${to}`);
}

export async function openSpaces(config: Pick<Config, 'spaces'>, opts?: SpaceOptions): Promise<Space[]> {
  const spaces: Space[] = [];
  for (const cfg of config.spaces || []) {
    const s = new Space(cfg, opts);
    try {
      await s.load();
      spaces.push(s);
    } catch (e) {
      console.error(`Space ${cfg.id}: ${(e as Error).message}`);
    }
  }
  return spaces;
}
