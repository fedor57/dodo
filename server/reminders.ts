// Reminders through Google Tasks. dodo sends no notifications itself: a task with `remind: [Alex]`
// is mirrored into Alex's Google Tasks with a date and a time, so Google pushes it to the phone and
// shows it in Google Calendar. Only tasks with `remind` are mirrored, and only for members who
// connected their own Google account (server/google.ts; in the app: Settings, Task reminders).
//
// Identity: the mirror's Google task id is written into the task file (`google: {Alex: <id>}`), so
// renames and moves by anyone keep the link; a copy (two tasks with one id) loses it. Google gives
// every occurrence of a recurring task its own id: the file holds the current occurrence's, and the
// next one is found by the task's dodo link in its description.
//
// The data syncs both ways; an edit on either side is the person's decision. The state file
// (data/reminders.json) keeps, per mirror, what both sides agreed on at the last sync (`last`): a
// field that differs from it on one side changed there and is carried over; changed on both, the
// later change wins (dodo on a tie).
//   dodo -> Google: title (or `name`), notes and the task's link, the moment (shared/reminders.ts),
//     the deadline, the recurrence, done / reopened. Only fields changed in dodo are sent, so a time
//     moved in Google (a snooze) stays until the plan changes in dodo.
//   Google -> dodo: done / reopened (one done for all: the others' mirrors follow), the title, the
//     deadline; deleted = that person's reminder is removed. A moved date or time is a snooze: it
//     stays in Google. The description is not read back.
// A task's moment is null (no date): its mirror is removed; it comes back with a date.
// Repeating tasks become Google recurring tasks when shared/reminders.ts googleRule maps them (so
// pushes keep coming while dodo is down); "every!" and other repeats are mirrored one occurrence at a
// time: when it is done, the next is created.
// Without state (a lost state file, an adopted task) the next pass takes Google's fields as `last`,
// so dodo's values are sent where they differ.
import fs from 'node:fs/promises';
import * as engine from './engine.ts';
import { fail } from './errors.ts';
import { parseTask, serializeTask } from './kinds/task.ts';
import { isMemberNamed } from '../shared/model.ts';
import { remindMoment, googleRule, repeatPhrase, REMIND_DEFAULTS, type GoogleRule, type RemindDefaults } from '../shared/reminders.ts';
import { TasksMcp, type GTask, type GTaskInput, type TasksApi } from './tasksmcp.ts';
import type { GoogleTask, RemindersInfo } from '../shared/types.ts';
import type { Google } from './google.ts';
import type { Space, Tx } from './store.ts';
import type { Actor, SpaceMember, Task, TaskFile } from './types.ts';

/** What both sides agreed on at the last sync. */
export interface Last {
  title: string;
  deadline: string | null;
  /** "YYYY-MM-DD HH:MM" as last sent */
  moment: string | null;
  /** ruleKey() of the recurrence last sent ('' = none) */
  rule: string;
  description: string;
  done: boolean;
  /** the dodo task's due at the last sync: a repeating task that moved on was done in dodo */
  due: string | null;
}
export interface Mirror {
  /** the member's email */
  person: string;
  space: string;
  /** a Google recurring task (else one task, one occurrence) */
  recurring: boolean;
  last: Last;
}
export interface PersonSettings {
  /** Space id -> the Google task list new mirrors go to */
  lists?: Record<string, string>;
  weekday?: string;
  weekend?: string;
}
export interface RemindersState { mirrors: Record<string, Mirror>; people: Record<string, PersonSettings> }

export interface RemindersOptions {
  spaces: Space[];
  stateFile: string;
  /** the app's public address, for the task links in Google ("https://dodo.example") */
  baseUrl: string;
  /** members' emails with Google Tasks connected */
  connected: () => Promise<string[]>;
  /** the Google Tasks of a connected member */
  tasksOf: (email: string) => Promise<TasksApi | null>;
  on?: boolean;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const short = (s: string): string => s.replace(/\s+/g, ' ').slice(0, 60);
const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A recurrence as a comparable key ('' for none). */
export function ruleKey(r: GoogleRule | null | undefined): string {
  if (!r) return '';
  const sched = r.dailySchedule ? { d: 1 } : r.weeklySchedule ? { w: [...r.weeklySchedule.daysOfWeek].sort() } : r.monthlySchedule ? { m: r.monthlySchedule } : r.yearlySchedule ? { y: 1 } : {};
  return JSON.stringify({ i: r.interval ?? 1, ...sched, e: r.endDate ?? null, c: r.countLimit ?? null });
}

/** A Google task's moment, "YYYY-MM-DD HH:MM" (or the date alone). */
const gMoment = (g: GTask): string | null => (g.scheduledDate ? `${g.scheduledDate}${g.scheduledTime ? ' ' + g.scheduledTime.slice(0, 5) : ''}` : null);

/** What dodo wants a mirror to be. */
interface Desired { title: string; description: string; moment: string | null; rule: GoogleRule | null; deadline: string | null; due: string | null }

export class Reminders {
  version = 0;
  private o: RemindersOptions;
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(o: RemindersOptions) { this.o = o; }

  get on(): boolean { return this.o.on !== false; }

  /** For the server: Google accounts through the Tasks MCP server. */
  static forGoogle(google: Google, o: Omit<RemindersOptions, 'connected' | 'tasksOf'>): Reminders {
    const clients = new Map<string, TasksMcp>();
    return new Reminders({
      ...o, on: o.on !== false && google.configured(),
      connected: async () => {
        const emails = [...new Set(o.spaces.flatMap(s => s.data.space.members.map(m => m.email?.toLowerCase()).filter((e): e is string => !!e)))];
        const out: string[] = [];
        for (const e of emails) if (await google.tasksAccount(e)) out.push(e);
        return out;
      },
      tasksOf: async email => {
        const account = await google.tasksAccount(email);
        if (!account) return null;
        if (!clients.has(account)) clients.set(account, new TasksMcp(() => google.token(account)));
        return clients.get(account)!;
      },
    });
  }

  // ---------- state ----------
  async load(): Promise<RemindersState> {
    try {
      const j: unknown = JSON.parse(await fs.readFile(this.o.stateFile, 'utf8'));
      if (isObj(j)) return { mirrors: isObj(j.mirrors) ? j.mirrors as Record<string, Mirror> : {}, people: isObj(j.people) ? j.people as Record<string, PersonSettings> : {} };
    } catch { /* none yet */ }
    return { mirrors: {}, people: {} };
  }
  private async save(st: RemindersState): Promise<void> {
    await fs.writeFile(this.o.stateFile, JSON.stringify(st, null, 1) + '\n', { mode: 0o600 });
  }

  /** Who can get reminders, with their default times (for the app's bell). */
  async info(): Promise<RemindersInfo> {
    if (!this.on) return { on: false, people: {} };
    const st = await this.load();
    const people: RemindersInfo['people'] = {};
    for (const e of await this.o.connected().catch(() => [])) people[e] = this.defaults(st, e);
    return { on: true, people };
  }
  private defaults(st: RemindersState, email: string): RemindDefaults {
    const p = st.people[email] ?? {};
    return { weekday: p.weekday ?? REMIND_DEFAULTS.weekday, weekend: p.weekend ?? REMIND_DEFAULTS.weekend };
  }

  // ---------- running ----------
  /** Run a pass soon (after a change): changes close together make one pass. */
  soon(ms = 3000): void {
    if (!this.on) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.pass().catch(e => console.error(`reminders: ${(e as Error).message}`)), ms);
    this.timer.unref?.();
  }

  /** One sync pass over every connected person (one at a time; a call during a pass runs another after it). */
  pass(): Promise<void> {
    if (!this.on) return Promise.resolve();
    if (this.running) { this.again = true; return this.running; }
    this.running = (async () => {
      try { await this.run(); } finally {
        this.running = null;
        if (this.again) { this.again = false; void this.pass(); }
      }
    })();
    return this.running;
  }

  private connectedWere = '';
  private async run(): Promise<void> {
    const st = await this.load();
    await this.dropCopies();
    const connected = await this.o.connected();
    if (connected.join(',') !== this.connectedWere) { this.connectedWere = connected.join(','); this.version++; } // the app's bells follow
    for (const email of connected) {
      try {
        const api = await this.o.tasksOf(email);
        if (!api) continue;
        await this.person(st, email, api);
      } catch (e) { console.error(`reminders (${email}): ${(e as Error).message}`); }
      await this.save(st);
    }
  }

  // ---------- tasks and bindings ----------
  private member(s: Space, email: string): SpaceMember | undefined {
    return s.data.space.members.find(m => m.email?.toLowerCase() === email);
  }
  /** The key a member has in a task's `google` (as written), or their name. */
  private keyIn(t: TaskFile, name: string): string { return Object.keys(t.google).find(k => sameName(k, name)) ?? name; }
  /** Every bound Google id: where it is. */
  private bindings(): Map<string, { s: Space; path: string; name: string }> {
    const out = new Map<string, { s: Space; path: string; name: string }>();
    for (const s of this.o.spaces) for (const t of [...s.data.tasks].sort((a, b) => a.path.localeCompare(b.path)))
      for (const [name, id] of Object.entries(t.google)) if (!out.has(id)) out.set(id, { s, path: t.path, name });
    return out;
  }
  private find(gid: string): { s: Space; t: Task; name: string } | null {
    const b = this.bindings().get(gid);
    const t = b && engine.taskAt(b.s.data, b.path);
    return b && t ? { s: b.s, t, name: b.name } : null;
  }

  /** Change one task file in a commit of its own (the bot's). */
  private edit(s: Space, path: string, message: string, fn: (t: TaskFile) => void): Promise<void> {
    return s.change(message, null, async (tx: Tx, data) => {
      const t = structuredClone(engine.findTask(data, path)) as TaskFile;
      const before = serializeTask(t);
      fn(t);
      const text = serializeTask({ ...t, updatedFile: null });
      if (text !== before) await tx.write(path + '.yaml', text);
    });
  }

  /** A copy loses its links: an id held by two tasks stays with the first (by path). */
  private async dropCopies(): Promise<void> {
    for (const s of this.o.spaces) {
      const seen = new Set<string>(), copies: { path: string; key: string }[] = [];
      for (const x of this.o.spaces) for (const t of [...x.data.tasks].sort((a, b) => a.path.localeCompare(b.path))) for (const [k, id] of Object.entries(t.google)) {
        if (seen.has(id) && x === s) copies.push({ path: t.path, key: k });
        seen.add(id);
      }
      if (!copies.length) continue;
      await s.change(`Reminders: ${copies.length} cop${copies.length === 1 ? 'y loses its' : 'ies lose their'} Google Tasks link`, null, async (tx, data) => {
        for (const c of copies) {
          const t = structuredClone(engine.findTask(data, c.path)) as TaskFile;
          delete t.google[c.key];
          await tx.write(c.path + '.yaml', serializeTask({ ...t, updatedFile: null }));
        }
      });
    }
  }

  /** The task's address in the app: in the mirror's description, and how occurrences are found. */
  link(s: Space, path: string): string { return `${this.o.baseUrl.replace(/\/+$/, '')}/#/task/${s.id}/${path}`; }

  private desired(s: Space, t: Task, d: RemindDefaults): Desired {
    const sp = s.data.space;
    const moment = remindMoment({ due: t.due, deadline: t.deadline, remindAt: t.remindAt, slot: t.slot }, { slots: sp.slots, slotsWeekend: sp.slots_weekend }, d);
    const rule = googleRule(t.repeat, t.due, t.until);
    const head = t.description.split('\n').filter(l => l.trim()).slice(0, 3).join('\n').slice(0, 500);
    return {
      title: (t.name || t.title).slice(0, 1000), description: (head ? head + '\n\n' : '') + this.link(s, t.path),
      moment, rule, deadline: rule ? null : t.deadline, due: t.due,
    };
  }

  // ---------- one person ----------
  private async person(st: RemindersState, email: string, api: TasksApi): Promise<void> {
    const gs = await api.all();
    const byId = new Map(gs.map(g => [g.id, g]));
    const ctx = { st, email, api, byId, lists: null as Promise<{ id: string; title: string }[]> | null };
    for (const s of this.o.spaces) {
      const m = this.member(s, email);
      if (!m) continue;
      const paths = s.data.tasks.filter(t => t.remind.some(n => isMemberNamed(m, n)) || Object.keys(t.google).some(k => sameName(k, m.name))).map(t => t.path);
      for (const path of paths) {
        try { await this.one(ctx, s, m, path); } catch (e) { console.error(`reminders (${email}) ${s.id}/${path}: ${(e as Error).message}`); }
      }
    }
    // Mirrors whose task is gone (deleted in dodo): removed in Google. A done task that went to the
    // archive is only forgotten. A Space with files it could not read is left alone this time.
    const bound = this.bindings();
    for (const [gid, mir] of Object.entries(st.mirrors)) {
      if (mir.person !== email || bound.has(gid)) continue;
      const s = this.o.spaces.find(x => x.id === mir.space);
      if (!s || s.problems.length) continue;
      const g = byId.get(gid);
      if (g && !g.deleted && !g.completed && !mir.last.done) await this.removeG(api, g, mir.recurring).catch(e => console.error(`reminders (${email}): ${(e as Error).message}`));
      delete st.mirrors[gid];
    }
  }

  private async listFor(ctx: { st: RemindersState; email: string; api: TasksApi; lists: Promise<{ id: string; title: string }[]> | null }, s: Space): Promise<string> {
    const p = (ctx.st.people[ctx.email] ??= {});
    const lists = await (ctx.lists ??= ctx.api.lists());
    const known = p.lists?.[s.id];
    if (known && lists.some(l => l.id === known)) return known;
    const title = `dodo · ${s.data.space.name}`;
    const l = lists.find(x => x.title === title) ?? await ctx.api.createList(title);
    if (!lists.includes(l)) lists.push(l);
    (p.lists ??= {})[s.id] = l.id;
    return l.id;
  }

  private gInput(d: Desired, tz: string): GTaskInput {
    const date = d.rule && d.due ? d.due.slice(0, 10) : d.moment!.slice(0, 10);
    return {
      title: d.title, description: d.description, scheduledDate: date, scheduledTime: `${d.moment!.slice(11, 16)}:00`, timeZone: tz,
      ...(d.rule ? { recurrenceRule: d.rule } : d.deadline ? { deadlineDate: d.deadline } : {}),
    };
  }

  /** Remove a mirror in Google. A series Google will not delete is ended instead. */
  private async removeG(api: TasksApi, g: GTask, recurring: boolean): Promise<void> {
    if (!recurring) return api.remove(g.id);
    try { await api.remove(g.id, true); } catch {
      const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
      if (g.recurrenceRule) await api.update(g.id, { recurrenceRule: { ...g.recurrenceRule, endDate: yesterday, countLimit: undefined } }, true).catch(() => {});
      await api.remove(g.id);
    }
  }

  /** The next open occurrence of a recurring mirror: same link in the description (or same list
   * and title), not bound to another task, the earliest. */
  private nextOccurrence(byId: Map<string, GTask>, g: GTask | undefined, link: string, title: string): GTask | null {
    const bound = this.bindings();
    const open = [...byId.values()].filter(x => !x.completed && !x.deleted && x.recurrenceRule && x.id !== g?.id && !bound.has(x.id));
    const hit = open.filter(x => x.description.includes(link)).concat(open.filter(x => g && x.taskListId === g.taskListId && x.title === title));
    return hit.sort((a, b) => (a.scheduledDate ?? '').localeCompare(b.scheduledDate ?? ''))[0] ?? null;
  }

  private async rebind(st: RemindersState, s: Space, path: string, key: string, from: string | null, to: string | null, why: string): Promise<void> {
    await this.edit(s, path, why, t => { if (to) t.google[key] = to; else delete t.google[key]; });
    if (from && to && st.mirrors[from]) st.mirrors[to] = st.mirrors[from];
    if (from) delete st.mirrors[from];
  }

  private async one(ctx: { st: RemindersState; email: string; api: TasksApi; byId: Map<string, GTask>; lists: Promise<{ id: string; title: string }[]> | null }, s: Space, m: SpaceMember, path0: string): Promise<void> {
    const { st, api, byId } = ctx;
    const tz = s.data.space.timezone;
    let t = engine.taskAt(s.data, path0);
    if (!t) return;
    const key = this.keyIn(t, m.name);
    const gid = t.google[key];
    const wants = t.remind.some(n => isMemberNamed(m, n));
    let D = this.desired(s, t, this.defaults(st, ctx.email));

    // No mirror yet: create one (a dated, open task with the person's bell).
    if (!gid) {
      if (!wants || t.done || !D.moment) return;
      const g = await api.create({ ...this.gInput(D, tz), taskListId: await this.listFor(ctx, s) });
      st.mirrors[g.id] = { person: ctx.email, space: s.id, recurring: !!D.rule, last: { ...D, rule: ruleKey(D.rule), done: false } };
      await this.save(st); // before the file: a failed commit leaves an orphan the next pass removes
      byId.set(g.id, g);
      await this.edit(s, t.path, `Reminder in Google Tasks (${m.name}): ${short(t.title)}`, x => { x.google[key] = g.id; });
      return;
    }
    const g = byId.get(gid);
    let mir = st.mirrors[gid];
    const later = (gModified: string) => !!t && Date.parse(gModified) > Date.parse(t.updated); // Google's change is the later one

    // The bell was taken off in dodo: the mirror goes.
    if (!wants) {
      if (g && !g.deleted) await this.removeG(api, g, mir?.recurring ?? !!g.recurrenceRule);
      await this.rebind(st, s, t.path, key, gid, null, `Reminder off (${m.name}): ${short(t.title)}`);
      return;
    }
    // Not in Google (an old occurrence it dropped, or gone): follow a series, else link afresh next time.
    if (!g) {
      const next = mir?.recurring ? this.nextOccurrence(byId, undefined, this.link(s, t.path), D.title) : null;
      await this.rebind(st, s, t.path, key, gid, next?.id ?? null, `Reminders: ${next ? 'next occurrence' : 'mirror gone'} (${m.name}): ${short(t.title)}`);
      return;
    }
    // Deleted in Google: that person's reminder is removed.
    if (g.deleted) {
      await this.edit(s, t.path, `Reminder removed via Google Tasks (${m.name}): ${short(t.title)}`, x => {
        x.remind = x.remind.filter(n => !isMemberNamed(m, n));
        delete x.google[key];
      });
      delete st.mirrors[gid];
      return;
    }
    // No state (lost, or adopted): Google's fields are what was agreed, so dodo's are sent.
    if (!mir) {
      mir = st.mirrors[gid] = {
        person: ctx.email, space: s.id, recurring: !!g.recurrenceRule,
        last: { title: g.title, deadline: g.deadlineDate, moment: gMoment(g), rule: ruleKey(g.recurrenceRule), description: g.description, done: g.completed, due: t.due },
      };
    }
    const L = mir.last;
    const reload = (): Task | undefined => { const f = this.find(gid); return f?.t; };

    // ----- done -----
    if (mir.recurring) {
      if (L.done) { // waiting for the series' next occurrence (after a done on either side)
        const next = this.nextOccurrence(byId, g, this.link(s, t.path), D.title);
        if (next) {
          await this.rebind(st, s, t.path, key, gid, next.id, `Reminders: next occurrence (${m.name}): ${short(t.title)}`);
          st.mirrors[next.id]!.last = { ...L, done: false, due: t.due, moment: gMoment(next), title: next.title };
        }
        return;
      }
      if (g.completed) { // an occurrence ticked in Google: the occurrence dodo had then is done
        await s.change(`Done via Google Tasks (${m.name}): ${short(t.title)}`, null, (tx, data) => engine.completeTask(tx, data, t!.path, L.due));
        L.done = true;
        L.due = reload()?.due ?? L.due;
        return;
      }
      if (t.due && L.due && t.due > L.due && D.rule && ruleKey(D.rule) === L.rule) { // moved on in dodo: done there
        await api.complete(gid);
        L.done = true;
        L.due = t.due;
        return;
      }
    } else {
      const dodoDone = !!t.done, gDone = g.completed;
      const movedOn = !!(t.repeat && t.due && L.due && t.due > L.due); // a repeat counted from completion, done in dodo
      if ((dodoDone !== L.done || movedOn) && gDone === L.done) {
        if (dodoDone || movedOn) await api.complete(gid); else await api.uncomplete(gid);
      } else if (gDone !== L.done && dodoDone === L.done && !movedOn) {
        if (gDone) await s.change(`Done via Google Tasks (${m.name}): ${short(t.title)}`, null, (tx, data) => engine.completeTask(tx, data, t!.path, L.due));
        else await s.change(`Reopened via Google Tasks (${m.name}): ${short(t.title)}`, null, (tx, data) => engine.reopenTask(tx, data, t!.path));
        t = reload();
        if (!t) return;
      }
      if (movedOn || (t.repeat && !t.done && (gDone || dodoDone))) { // this occurrence is done: the next gets a mirror of its own
        await this.rebind(st, s, t.path, key, gid, null, `Reminders: next occurrence (${m.name}): ${short(t.title)}`);
        return;
      }
      L.done = !!t.done;
      L.due = t.due;
      if (t.done) return;
    }
    D = this.desired(s, t, this.defaults(st, ctx.email));

    // ----- title: both ways -----
    if (D.title !== L.title || g.title !== L.title) {
      const dodoChanged = D.title !== L.title, gChanged = g.title !== L.title && g.title !== D.title;
      if (gChanged && (!dodoChanged || later(g.lastModified)) && g.title.trim()) {
        const title = g.title.replace(/\s+/g, ' ').trim();
        const field = t.name ? { name: title.slice(0, 30) } : { title: title.slice(0, 500) };
        await s.change(`Rename via Google Tasks (${m.name}): ${short(t.title)} → ${short(title)}`, null, (tx, data) => engine.updateTask(tx, data, t!.path, field));
        t = reload();
        if (!t) return;
        D = this.desired(s, t, this.defaults(st, ctx.email));
        if (D.title !== g.title) await api.update(gid, { title: D.title }, mir.recurring); // the name was cut to fit
      } else if (dodoChanged) await api.update(gid, { title: D.title }, mir.recurring);
      L.title = D.title;
    }
    // ----- deadline: both ways (not on recurring tasks) -----
    if (!mir.recurring && (D.deadline !== L.deadline || g.deadlineDate !== L.deadline)) {
      const dodoChanged = D.deadline !== L.deadline, gChanged = g.deadlineDate !== L.deadline && g.deadlineDate !== D.deadline;
      if (gChanged && (!dodoChanged || later(g.lastModified))) {
        await s.change(`Deadline via Google Tasks (${m.name}): ${short(t.title)}`, null, (tx, data) => engine.updateTask(tx, data, t!.path, { deadline: g.deadlineDate }));
        t = reload();
        if (!t) return;
        D = this.desired(s, t, this.defaults(st, ctx.email));
      } else if (dodoChanged) await api.update(gid, { deadlineDate: D.deadline ?? '', timeZone: tz });
      L.deadline = D.deadline;
    }
    // ----- from dodo only: the moment, the recurrence, the description -----
    if (!D.moment) { // no date any more: no reminder until there is one
      await this.removeG(api, g, mir.recurring);
      await this.rebind(st, s, t.path, key, gid, null, `Reminder off until dated (${m.name}): ${short(t.title)}`);
      return;
    }
    const rule = ruleKey(D.rule);
    if (!!D.rule !== mir.recurring) { // repeating <-> once: Google cannot change that, so a new mirror
      await this.removeG(api, g, mir.recurring);
      await this.rebind(st, s, t.path, key, gid, null, `Reminders: mirror replaced (${m.name}): ${short(t.title)}`);
      return;
    }
    if (D.moment !== L.moment || rule !== L.rule || D.description !== L.description) {
      const input: GTaskInput = { description: D.description, timeZone: tz };
      if (D.moment !== L.moment || rule !== L.rule) Object.assign(input, { scheduledDate: this.gInput(D, tz).scheduledDate, scheduledTime: `${D.moment.slice(11, 16)}:00` });
      if (D.rule && rule !== L.rule) input.recurrenceRule = D.rule;
      const res = await api.update(gid, input, mir.recurring);
      Object.assign(L, { moment: D.moment, rule, description: D.description });
      if (res.id && res.id !== gid) await this.rebind(st, s, t.path, key, gid, res.id, `Reminders: next occurrence (${m.name}): ${short(t.title)}`);
    }
  }

  // ---------- Google tasks dodo did not make ----------
  /** A person's open Google tasks with no dodo task linked (nor a dodo link in their description). */
  async unlinked(email: string): Promise<GoogleTask[]> {
    const api = await this.o.tasksOf(email.toLowerCase());
    if (!api) return fail(400, 'Google Tasks is not connected for you: connect it on the Google page');
    const [gs, lists] = await Promise.all([api.all(), api.lists()]);
    const bound = this.bindings();
    return gs.filter(g => !g.completed && !g.deleted && !bound.has(g.id) && !/#\/task\//.test(g.description)).map(g => ({
      id: g.id, list: lists.find(l => l.id === g.taskListId)?.title ?? g.taskListId, title: g.title, notes: g.description,
      date: g.scheduledDate, time: g.scheduledTime?.slice(0, 5) ?? null, deadline: g.deadlineDate,
      repeat: g.recurrenceRule ? repeatPhrase(g.recurrenceRule) ?? JSON.stringify(g.recurrenceRule) : null,
    }));
  }

  /** Link a person's Google task to a dodo task (`path`), or make a task from it (in `project`). The
   * Google task stays where it is and becomes the mirror; the next pass adds the dodo link to it. */
  async adopt(email: string, gid: string, s: Space, actor: Actor, path: string | null, project: string | null): Promise<string> {
    const api = await this.o.tasksOf(email.toLowerCase());
    if (!api) return fail(400, 'Google Tasks is not connected for you: connect it on the Google page');
    const m = this.member(s, email.toLowerCase()) ?? fail(403, `you are not a member of ${s.id}`);
    const g = (await api.all()).find(x => x.id === gid && !x.deleted) ?? fail(404, 'No such Google task');
    if (this.bindings().has(gid)) fail(400, 'That Google task is already linked to a dodo task');
    // A mirror needs a date: an undated Google task would lose its place (the pass removes a mirror
    // whose task has no date).
    if (!g.scheduledDate) fail(400, 'It has no date in Google: give it one there first, or add the task to dodo by hand');
    const repeat = g.recurrenceRule ? repeatPhrase(g.recurrenceRule) : null;
    if (g.recurrenceRule && !repeat) fail(400, 'Its recurrence has no dodo phrase: make it a simpler repeat in Google first');
    const time = g.scheduledTime?.slice(0, 5) ?? null;
    let target = path;
    if (target) {
      const t = engine.findTask(s.data, target);
      const key = this.keyIn(t, m.name);
      if (t.google[key]) fail(400, `${t.title} already has a reminder for ${m.name}`);
      await s.change(`Link Google task (${m.name}): ${short(t.title)}`, actor, async (tx, data) => {
        const x = structuredClone(engine.findTask(data, target!)) as TaskFile;
        if (!x.remind.some(n => isMemberNamed(m, n))) x.remind = [...x.remind, m.name];
        if (!x.due && !x.deadline) Object.assign(x, { due: g.scheduledDate, remindAt: time }); // the date Google has
        x.google[key] = gid;
        await tx.write(x.path + '.yaml', serializeTask({ ...x, updatedFile: null }));
      });
    } else {
      target = await s.change(`Add task from Google Tasks (${m.name}): ${short(g.title)}`, actor, async (tx, data) => {
        const p = await engine.createTask(tx, data, {
          title: g.title.replace(/\s+/g, ' ').trim() || 'Google task', description: g.description, project: project ?? 'inbox',
          due: g.scheduledDate, repeat, deadline: repeat ? null : g.deadlineDate, remind: [m.name], remindAt: time,
        });
        const x = parseTask((await tx.read(p + '.yaml'))!, p, data.space.timezone);
        x.google[m.name] = gid;
        await tx.write(p + '.yaml', serializeTask(x));
        return p;
      });
    }
    const st = await this.load();
    const t = engine.findTask(s.data, target);
    st.mirrors[gid] = {
      person: email.toLowerCase(), space: s.id, recurring: !!g.recurrenceRule,
      last: { title: g.title, deadline: g.deadlineDate, moment: gMoment(g), rule: ruleKey(g.recurrenceRule), description: g.description, done: false, due: t.due },
    };
    await this.save(st);
    this.soon(500);
    return target;
  }
}

/** Reminders as one member uses them: their own Google tasks, and who else in their Spaces has them on. */
export class OwnReminders {
  #all: Reminders;
  #email: string;
  #spaces: Space[];
  constructor(all: Reminders, email: string, spaces: Space[]) { this.#all = all; this.#email = email; this.#spaces = spaces; }

  /** Moves when anyone's connection changes (for the state's tag). */
  get version(): Reminders['version'] { return this.#all.version; }
  async info(): Promise<RemindersInfo> {
    const known = new Set(this.#spaces.flatMap(s => s.data.space.members.map(m => m.email?.toLowerCase())));
    const { on, people } = await this.#all.info();
    return { on, people: Object.fromEntries(Object.entries(people).filter(([email]) => known.has(email.toLowerCase()))) };
  }
  unlinked(): Promise<GoogleTask[]> { return this.#all.unlinked(this.#email); }
  adopt(gid: string, s: Space, actor: Actor, path: string | null, project: string | null): Promise<string> { return this.#all.adopt(this.#email, gid, s, actor, path, project); }
  soon(ms?: number): void { this.#all.soon(ms); }
}
