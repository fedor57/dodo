// The day of a family or a person (docs/product.md §3, §7): one function for every surface (the
// personal and family dashboards, the wall board, the person week). It gives a sensible day
// without the planner; plan lines refine it.
//
// What lands on a day D:
//  1. Schedule: items with `at` on D (one-off or recurring). A plan line for that item on D
//     replaces the occurrence (a `skipped` line cancels it).
//  2. Arrivals: one-off tasks with `due` = D, or with a deadline on D (again, when they started
//     earlier: the deadline day shows them "due today" whatever the surface).
//  Items with `until` stop after that date (the plan for them ends there).
//  3. Plan lines of D: placements, sizes, additions, free text. Routines with a cadence or an aim
//     appear only through plan lines.
//  4. Carried over (only when the surface does not show the earlier days): undone items of the
//     days since the previous Monday, by pressure: deadline and cadence until done or re-planned,
//     no pressure or free text for 3 days, `at` and `aim` never.
//  5. Calendar events (sources/calendar/): each occurrence on its day, all-day ones first. They
//     are never carried over; a plan line can mark one done or skipped, or move it in the day.
// A plan line in this or the next week that points to a one-off task moves it: the task no longer
// lands by its own `due` / `at`.
import { addDays, fromYmd, ymd } from './dates.ts';
import { isMemberNamed, effectivePriority } from './model.ts';
import { isBad, linkName, linkTarget, type PlanLine } from './lines.ts';
import { weekDates as weekDatesOf, atOn, fmtEffort, isRecurringAt, isRoutine, parseEffort, periodKind, pressureOf, rhythmOf, weekCount, weekOf, weekdayOf, WEEKDAYS, type Pressure, type Rhythm, type Weekday } from './rhythm.ts';
import { startsOn } from './recur.ts';
import { MESSAGES } from './messages.ts';
import type { CalEvent, Member, People, Plan, Task } from './types.ts';

/** What the assembly needs of a Space: its settings, tasks (open and recently done) and the plans
 * of the weeks around the day (the previous, current and next week). */
export interface DaySpace {
  id: string;
  timezone: string;
  members: Member[];
  slots: Record<string, string>;
  slotsWeekend: Record<string, string>;
  tasks: Task[];
  plans: Plan[];
  events: CalEvent[];
}

/** Where a plan line is. */
export interface LineRef { space: string; period: string; list: Weekday; index: number }

/** How to mark an entry done: complete the task itself, or a plan op (`done` / `undo` on a line,
 * found by index or added by `what`). */
export type Mark =
  | { kind: 'task'; space: string; id: string }
  | { kind: 'line'; space: string; period: string; list: Weekday; index?: number; what?: string };

export interface DayEntry {
  /** stable within the day: "<space>/<task id>" or "<space>/<period>/<list>/<index>" */
  key: string;
  space: string;
  date: string;
  band: 'schedule' | 'todo';
  title: string;
  name: string | null;
  /** the item (null: free text, or a link to an item that does not exist) */
  task: Task | null;
  /** the plan line it comes from, if any */
  line: LineRef | null;
  /** the calendar event it is an occurrence of, and when that occurrence ends ("YYYY-MM-DD[ HH:MM]") */
  event: CalEvent | null;
  until: string | null;
  /** a later day of an event that lasts several days */
  continued: boolean;
  mark: Mark;
  /** "HH:MM" */
  time: string | null;
  slot: string | null;
  /** emails, 'all', or null = not decided (shown as everyone) */
  who: People | null;
  /** minutes */
  effort: number | null;
  /** a key item (`!` in its plan line) */
  important: boolean;
  done: boolean;
  pressure: Pressure;
  /** carried over from this date */
  from: string | null;
  deadline: string | null;
  /** aim: done this week (count or minutes) of target */
  aim: { done: number; target: number; unit: 'count' | 'minutes' } | null;
  /** cadence: the last date it was done, and whether that is over 1.5x the cadence ago */
  lastDone: string | null;
  stale: boolean;
  note: string | null;
}

export interface DayOptions {
  /** add undone items of earlier days (a surface that does not show those days) */
  carry?: boolean;
}

const localDate = (iso: string, tz: string): string => {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso)); }
  catch { return iso.slice(0, 10); }
};
const shift = (date: string, n: number): string => ymd(addDays(fromYmd(date), n));
const daysBetween = (a: string, b: string): number => Math.round((fromYmd(b).getTime() - fromYmd(a).getTime()) / 864e5);
const isMessageLine = (l: PlanLine): boolean => l.link && linkTarget(l.what).startsWith(`${MESSAGES}/`);
const isTime = (s: string | null): s is string => !!s && /^\d{2}:\d{2}$/.test(s);
/** The end of an event's occurrence that starts on `date` (its end moved by as many days). */
const occurrenceEnd = (ev: CalEvent, date: string): string | null =>
  ev.end ? shift(date, daysBetween(ev.start.slice(0, 10), ev.end.slice(0, 10))) + ev.end.slice(10) : null;

/** One Space's view of the days around a date: lookups shared by the steps. */
class SpaceDays {
  sp: DaySpace;
  tasks: Map<string, Task>;
  plans: Map<string, Plan>;
  events: Map<string, CalEvent>;
  rhythms = new Map<string, Rhythm>();
  constructor(sp: DaySpace) {
    this.sp = sp;
    this.tasks = new Map(sp.tasks.map(t => [t.id, t]));
    this.plans = new Map(sp.plans.map(p => [p.period, p]));
    this.events = new Map(sp.events.map(e => [e.path, e]));
  }
  rhythm(t: Task): Rhythm { let r = this.rhythms.get(t.id); if (!r) { r = rhythmOf(t); this.rhythms.set(t.id, r); } return r; }
  oneOff(t: Task): boolean { return !isRoutine(this.rhythm(t)); }
  doneDate(t: Task): string | null { return t.done ? localDate(t.done, this.sp.timezone) : null; }
  /** the lines of a date, with their places */
  linesOn(date: string): { l: PlanLine; ref: LineRef }[] {
    const period = weekOf(date), list = weekdayOf(date);
    return (this.plans.get(period)?.days[list] || []).flatMap((l, index) => (isBad(l) ? [] : [{ l, ref: { space: this.sp.id, period, list, index } }]));
  }
  taskOf(l: PlanLine): Task | undefined { return l.link ? this.tasks.get(linkTarget(l.what)) : undefined; }
  eventOf(l: PlanLine): CalEvent | undefined { return l.link ? this.events.get(linkTarget(l.what)) : undefined; }
  /** one-off tasks that a line in this or the next week points to: the plan places them */
  planned(date: string): Set<string> {
    const out = new Set<string>();
    for (const week of [weekOf(date), weekOf(shift(date, 7))]) {
      for (const lines of Object.values(this.plans.get(week)?.days || {})) {
        for (const l of lines || []) { if (isBad(l)) continue; const t = this.taskOf(l); if (t && this.oneOff(t)) out.add(t.id); }
      }
    }
    return out;
  }
  people(names: string[]): People {
    if (names.includes('all')) return 'all';
    return names.map(n => this.sp.members.find(m => isMemberNamed(m, n))?.email || n);
  }
  /** who an occurrence of a task is for: a rotating routine picks one person */
  whoOf(t: Task, date: string): People | null {
    const r = this.rhythm(t);
    if (!r.rotate || !Array.isArray(t.who) || t.who.length < 2) return t.who;
    const n = r.rotate === 'weekly' ? weekCount(date) : r.rotate === 'daily' ? Math.round(fromYmd(date).getTime() / 864e5) : this.doneLines(t, date).length;
    return [t.who[n % t.who.length]!];
  }
  /** done plan lines of a task on dates before or on `date`, newest first, from the loaded plans */
  doneLines(t: Task, until: string): { date: string; l: PlanLine }[] {
    const out: { date: string; l: PlanLine }[] = [];
    for (const p of this.plans.values()) {
      if (periodKind(p.period) !== 'week') continue;
      const dates = weekDatesOf(p.period);
      WEEKDAYS.forEach((d, i) => {
        for (const l of p.days[d] || []) if (!isBad(l) && l.done && dates[i]! <= until && this.taskOf(l) === t) out.push({ date: dates[i]!, l });
      });
    }
    return out.sort((a, b) => b.date.localeCompare(a.date));
  }
}

function slotOrder(sp: DaySpace, date: string): string[] {
  const weekend = ['sat', 'sun'].includes(weekdayOf(date));
  return Object.keys(weekend && Object.keys(sp.slotsWeekend).length ? sp.slotsWeekend : sp.slots);
}

/** The entries of one Space on a date, without carried-over items. */
function baseDay(S: SpaceDays, date: string): DayEntry[] {
  const out: DayEntry[] = [];
  const onDay = new Set<string>(); // tasks with a line on this date (also skipped ones)
  const lines = S.linesOn(date);
  for (const { l } of lines) { const t = S.taskOf(l) ?? S.eventOf(l); if (t) onDay.add('path' in t ? t.path : t.id); }

  const entry = (t: Task | null, fields: Partial<DayEntry> & { key: string; title: string }): DayEntry => {
    const r = t ? S.rhythm(t) : null;
    const e: DayEntry = {
      space: S.sp.id, date, band: 'todo', name: t?.name ?? null, task: t, line: null, event: null, until: null, continued: false, mark: t ? { kind: 'task', space: S.sp.id, id: t.id } : { kind: 'line', space: S.sp.id, period: weekOf(date), list: weekdayOf(date) },
      time: null, slot: t?.slot ?? null, who: t ? S.whoOf(t, date) : null, effort: r?.effort ?? null, important: false, done: false,
      pressure: r ? pressureOf(r) : 'none', from: null, deadline: t?.deadline ?? null, aim: null, lastDone: null, stale: false, note: null,
      ...fields,
    };
    if (t && r) {
      if (isRoutine(r)) e.band = 'schedule';
      if (r.aim) {
        const week = S.doneLines(t, date).filter(x => weekOf(x.date) === weekOf(date));
        e.aim = 'count' in r.aim
          ? { done: week.length, target: r.aim.count, unit: 'count' }
          : { done: week.reduce((n, x) => n + (parseEffort(x.l.effort) ?? r.effort ?? 0), 0), target: r.aim.minutes, unit: 'minutes' };
      }
      if (r.cadence) {
        const last = S.doneLines(t, shift(date, -1))[0]?.date ?? null;
        e.lastDone = last;
        e.stale = !!last && daysBetween(last, date) > 1.5 * r.cadence;
      }
    }
    if (e.time) e.band = 'schedule';
    return e;
  };

  // 3. plan lines (a message's lines say on which days it shows: not entries)
  for (const { l, ref } of lines) {
    if (l.skipped !== null || isMessageLine(l)) continue;
    const ev = S.eventOf(l);
    if (ev) {
      out.push(entry(null, {
        key: `${S.sp.id}/${ev.path}`, title: ev.title, name: ev.name, event: ev, until: occurrenceEnd(ev, date), line: ref, band: 'schedule',
        mark: { kind: 'line', space: ref.space, period: ref.period, list: ref.list, index: ref.index },
        time: l.at && isTime(l.at) ? l.at : ev.start.length > 10 ? ev.start.slice(11, 16) : null,
        slot: l.at && !isTime(l.at) ? l.at : null, who: l.who.length ? S.people(l.who) : ev.who,
        ...(l.effort ? { effort: parseEffort(l.effort) } : {}), important: l.key, done: l.done !== null, note: l.note,
      }));
      continue;
    }
    const t = S.taskOf(l) ?? null;
    if (t && S.oneOff(t) && t.done && S.doneDate(t)! < date) continue; // done on an earlier day
    const at = l.at && isTime(l.at) ? l.at : null;
    const r = t ? S.rhythm(t) : null;
    const routineAt = t && r?.at ? atOn(r.at, date) : null;
    out.push(entry(t, {
      key: t ? `${S.sp.id}/${t.id}` : `${S.sp.id}/${ref.period}/${ref.list}/${ref.index}`,
      title: t ? t.title : l.what, line: ref,
      mark: t && S.oneOff(t) ? { kind: 'task', space: S.sp.id, id: t.id } : { kind: 'line', space: ref.space, period: ref.period, list: ref.list, index: ref.index },
      time: at ?? (routineAt || null) ?? (t?.due && t.due.date.length > 10 ? t.due.date.slice(11, 16) : null),
      slot: at ? null : l.at ?? t?.slot ?? null,
      ...(l.who.length ? { who: S.people(l.who) } : {}),
      ...(l.effort ? { effort: parseEffort(l.effort) } : {}),
      important: l.key,
      done: t && S.oneOff(t) ? !!t.done : l.done !== null,
      note: l.note,
    }));
  }

  // 5. calendar events
  for (const ev of S.sp.events) {
    if (onDay.has(ev.path)) continue;
    const first = ev.start.slice(0, 10), last = (ev.end ?? ev.start).slice(0, 10);
    const span = Math.max(0, daysBetween(first, last) - (ev.end && ev.end.length > 10 && ev.end.slice(11) === '00:00' ? 1 : 0));
    let k = 0;
    while (k <= span && !startsOn(ev.repeat, first, shift(date, -k), ev.except)) k++;
    if (k > span) continue;
    out.push(entry(null, {
      key: `${S.sp.id}/${ev.path}`, title: ev.title, name: ev.name, event: ev, until: occurrenceEnd(ev, shift(date, -k)), continued: k > 0, band: 'schedule', who: ev.who,
      time: k === 0 && ev.start.length > 10 ? ev.start.slice(11, 16) : null,
      mark: { kind: 'line', space: S.sp.id, period: weekOf(date), list: weekdayOf(date), what: ev.path },
    }));
  }

  // 1, 2. schedule and arrivals
  const planned = S.planned(date);
  for (const t of S.sp.tasks) {
    if (onDay.has(t.id)) continue;
    const r = S.rhythm(t);
    if (t.until && date > t.until) continue; // planned up to `until`
    if (!S.oneOff(t)) { // a routine lands by itself only through a recurring `at`
      const time = r.at && isRecurringAt(r.at) ? atOn(r.at, date) : null;
      if (time !== null) out.push(entry(t, { key: `${S.sp.id}/${t.id}`, title: t.title, time: time || null, mark: { kind: 'line', space: S.sp.id, period: weekOf(date), list: weekdayOf(date), what: linkName(t.id) } }));
      continue;
    }
    if (planned.has(t.id)) continue;
    const doneDay = S.doneDate(t);
    if (doneDay && doneDay !== date) continue;
    const atTime = r.at ? atOn(r.at, date) : null;
    const due = t.due?.date ?? null;
    if (atTime !== null) out.push(entry(t, { key: `${S.sp.id}/${t.id}`, title: t.title, time: atTime || null, done: !!t.done }));
    else if (due && due.slice(0, 10) === date) out.push(entry(t, { key: `${S.sp.id}/${t.id}`, title: t.title, time: due.length > 10 ? due.slice(11, 16) : null, done: !!t.done }));
    else if (!r.at && t.deadline === date && (!due || due.slice(0, 10) < date)) out.push(entry(t, { key: `${S.sp.id}/${t.id}`, title: t.title, done: !!t.done, from: due ? due.slice(0, 10) : null }));
  }
  return out;
}

/** Undone items of the days since the previous Monday that still press on `date`. */
function carried(S: SpaceDays, date: string, today: DayEntry[]): DayEntry[] {
  const start = shift(date, -7 - WEEKDAYS.indexOf(weekdayOf(date)));
  const latest = new Map<string, DayEntry>(); // per item: its latest earlier day
  for (let d = start; d < date; d = shift(d, 1)) for (const e of baseDay(S, d)) latest.set(e.key, e);
  const here = new Set(today.map(e => e.key));
  const out: DayEntry[] = [];
  for (const e of latest.values()) {
    if (here.has(e.key) || e.event) continue; // calendar events are never carried over
    const doneToday = e.task && S.oneOff(e.task) && e.task.done ? S.doneDate(e.task) === date : false;
    if (e.done && !doneToday) continue;
    const age = daysBetween(e.date, date);
    const keep = e.pressure === 'deadline' || e.pressure === 'cadence' || (e.pressure === 'none' && age <= 3);
    if (!keep) continue;
    // A routine done today gets its own line on today; free text is marked on its own line.
    const mark: Mark = e.task && !S.oneOff(e.task)
      ? { kind: 'line', space: S.sp.id, period: weekOf(date), list: weekdayOf(date), what: linkName(e.task.id) }
      : e.mark;
    out.push({ ...e, date, from: e.date, time: null, done: doneToday, mark });
  }
  return out;
}

/** The entries of a date across Spaces: schedule by time, then slot, then anytime; to-dos by key,
 * urgency and title. `today`: "YYYY-MM-DD", for urgency. */
export function assembleDay(spaces: DaySpace[], date: string, today: string, opts: DayOptions = {}): DayEntry[] {
  const out: DayEntry[] = [];
  for (const sp of spaces) {
    const S = new SpaceDays(sp);
    const base = baseDay(S, date);
    out.push(...base, ...(opts.carry ? carried(S, date, base) : []));
  }
  const slotRank = (e: DayEntry): number => {
    const sp = spaces.find(s => s.id === e.space)!;
    const i = e.slot ? slotOrder(sp, date).indexOf(e.slot) : -1;
    return i < 0 ? 99 : i;
  };
  const prio = (e: DayEntry): number => (e.task ? effectivePriority(e.task, today) : 4);
  return out.sort((a, b) => {
    if (a.band !== b.band) return a.band === 'schedule' ? -1 : 1;
    if (a.band === 'schedule') {
      const allDay = (e: DayEntry) => !!e.event && !e.time;
      if (allDay(a) !== allDay(b)) return allDay(a) ? -1 : 1; // all-day events first
      if (a.time && b.time) return a.time.localeCompare(b.time);
      if (!!a.time !== !!b.time) return a.time ? -1 : 1;
      return slotRank(a) - slotRank(b) || a.title.localeCompare(b.title);
    }
    if (a.important !== b.important) return a.important ? -1 : 1;
    return prio(a) - prio(b) || a.title.localeCompare(b.title);
  });
}

/** A deadline that is today or passed, on something not done: the board makes it stand out. */
export const dueNow = (e: Pick<DayEntry, 'deadline' | 'date' | 'done' | 'pressure'>): boolean => !!e.deadline && e.pressure === 'deadline' && e.deadline <= e.date && !e.done;

/** Does an entry concern this member (email)? Everyone (All) and not decided (null) do. */
export const concernsMember = (e: Pick<DayEntry, 'who'>, email: string): boolean => !Array.isArray(e.who) || e.who.includes(email);
/** For the All column: everyone, or not decided yet. */
export const forAll = (e: Pick<DayEntry, 'who'>): boolean => !Array.isArray(e.who);

/** The detail line of a box: time, status, effort ("16:30 · 3/5 this week · 30m"). `fmtDue`: a
 * deadline still to come, after "due" (default: as other days). */
export function detailOf(e: DayEntry, fmtDay: (date: string) => string, fmtDue = fmtDay): string {
  const parts: string[] = [];
  if (e.time) parts.push(e.time);
  if (e.event) {
    const end = e.until;
    if (end && end.slice(0, 10) > e.date && !(end.length > 10 && end.slice(0, 10) === shift(e.date, 1) && end.slice(11) === '00:00')) parts.push(`until ${fmtDay(end.slice(0, 10))}`);
    else if (end && end.length > 10 && end.slice(0, 10) === e.date) parts.push(`till ${end.slice(11, 16)}`);
    if (e.event.location) parts.push(e.event.location);
  }
  if (e.from) parts.push(`from ${fmtDay(e.from)}`);
  if (e.aim) parts.push(e.aim.unit === 'count' ? `${e.aim.done}/${e.aim.target} this week` : `${fmtEffort(e.aim.done) === '0m' ? '0' : fmtEffort(e.aim.done)}/${fmtEffort(e.aim.target)} this week`);
  if (e.lastDone) parts.push(`last done ${daysBetween(e.lastDone, e.date)} days ago`);
  if (e.deadline && e.pressure === 'deadline') parts.push(e.deadline > e.date ? `due ${fmtDue(e.deadline)}` : e.deadline === e.date ? 'due today' : `was due ${fmtDay(e.deadline)}`);
  if (e.effort && !e.aim) parts.push(fmtEffort(e.effort));
  return parts.join(' · ');
}

/** Who an entry is for on a family board: an entry of a Space shown on the board (not the board's
 * own Space) that names nobody is for that Space's owners (a child's own list goes to their column,
 * not to All). */
export function boardWho(e: Pick<DayEntry, 'who' | 'space'>, spaces: DaySpace[], home: string): People | null {
  if (e.space === home || e.who !== null) return e.who;
  const owners = spaces.find(s => s.id === e.space)?.members.filter(m => m.role === 'owner').map(m => m.email) ?? [];
  return owners.length ? owners : null;
}
