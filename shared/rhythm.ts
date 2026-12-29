// The new task fields' small languages (docs/storage-format.md, Routines) and plan periods: shared by
// the server (parsing files), the day assembly and the UI. Pure functions, no I/O.
import { addDays, fromYmd, pad, parseRecurrence, ymd, type Rule } from './dates.ts';

// ---------- weekdays ----------
/** Weekday keys in a week's order (plan files, `days:`). */
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = typeof WEEKDAYS[number];
/** JS getDay() (0 = Sunday) -> key */
export const weekdayOf = (date: string): Weekday => WEEKDAYS[(fromYmd(date).getDay() + 6) % 7]!;
const DAY_GROUPS: Record<string, readonly Weekday[]> = {
  weekdays: WEEKDAYS.slice(0, 5), weekends: ['sat', 'sun'], weekend: ['sat', 'sun'], daily: WEEKDAYS, 'every day': WEEKDAYS,
};

/** `days:` as written (a list of weekdays, or a word: weekdays, weekends, daily) -> weekday keys in
 * week order; null when it is not one. */
export function parseDays(v: unknown): Weekday[] | null {
  const words = (Array.isArray(v) ? v : [v]).map(x => String(x ?? '').trim().toLowerCase()).filter(Boolean);
  if (!words.length) return null;
  const out = new Set<Weekday>();
  for (const w of words) {
    const group = DAY_GROUPS[w];
    if (group) { group.forEach(d => out.add(d)); continue; }
    const d = WEEKDAYS.find(k => w === k || (w.length >= 3 && FULL[k].startsWith(w)));
    if (!d) return null;
    out.add(d);
  }
  return WEEKDAYS.filter(d => out.has(d));
}
const FULL: Record<Weekday, string> = { mon: 'monday', tue: 'tuesday', wed: 'wednesday', thu: 'thursday', fri: 'friday', sat: 'saturday', sun: 'sunday' };

/** Weekday keys -> how a file writes them: a word when they are one, else the list. */
export function daysOut(days: readonly Weekday[]): string | Weekday[] {
  const key = days.join(',');
  if (key === WEEKDAYS.join(',')) return 'daily';
  if (key === 'mon,tue,wed,thu,fri') return 'weekdays';
  if (key === 'sat,sun') return 'weekends';
  return [...days];
}

// ---------- durations ----------
/** "30m", "2h", "1h30m", "1.5h", "45 min" -> minutes; null when it is not a duration. */
export function parseEffort(v: unknown): number | null {
  const s = String(v ?? '').trim().toLowerCase().replace(/\s+/g, '');
  const m = /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+)(?:m|min|mins))?$/.exec(s);
  if (!m || (!m[1] && !m[2])) return null;
  const min = Math.round(Number(m[1] || 0) * 60 + Number(m[2] || 0));
  return min > 0 ? min : null;
}
/** minutes -> "30m", "2h", "1h30m" */
export const fmtEffort = (min: number): string => (min < 60 ? `${min}m` : min % 60 ? `${Math.floor(min / 60)}h${min % 60}m` : `${min / 60}h`);

// ---------- cadence ----------
const UNIT_DAYS: Record<string, number> = { day: 1, days: 1, d: 1, week: 7, weeks: 7, w: 7, month: 30, months: 30, year: 365, years: 365 };
/** `cadence:` "weekly", "4 days", "2 weeks", "every 10 days" -> days; null when it is not one. */
export function parseCadence(v: unknown): number | null {
  const s = String(v ?? '').trim().toLowerCase().replace(/^every\s+/, '');
  const word: Record<string, number> = { daily: 1, weekly: 7, fortnightly: 14, monthly: 30, yearly: 365, day: 1, week: 7, month: 30, year: 365, fortnight: 14 };
  if (word[s]) return word[s]!;
  const m = /^(\d+)\s*([a-z]+)$/.exec(s);
  return m && UNIT_DAYS[m[2]!] && +m[1]! > 0 ? +m[1]! * UNIT_DAYS[m[2]!]! : null;
}

// ---------- aim ----------
/** A target per week: a number of sessions, or a total time. */
export type Aim = { count: number } | { minutes: number };
/** `aim:` "5x/week", "5 times a week", "3h/week" -> the target; null when it is not one. */
export function parseAim(v: unknown): Aim | null {
  const s = String(v ?? '').trim().toLowerCase();
  const m = /^(.+?)\s*(?:\/|per|a)\s*week$/.exec(s);
  if (!m) return null;
  const n = /^(\d+)\s*(?:x|times)$/.exec(m[1]!.trim());
  if (n) return +n[1]! > 0 ? { count: +n[1]! } : null;
  const min = parseEffort(m[1]);
  return min ? { minutes: min } : null;
}

// ---------- at: a fixed time ----------
/** `at:` a date with an optional time (once), or a recurrence phrase with an optional time. */
export type At =
  | { once: string; time: string | null }
  | { rule: Rule; time: string | null };
const AT_TIME = /\s+(?:at\s+)?(\d{1,2}):(\d{2})$/;

/** "2026-12-03 10:00", "every tue 17:00", "every 1st 9:30", "every thu" -> At; null when it is not one.
 * Rules that need a starting date ("every other tue", "every 3 days") are not fixed times. */
export function parseAt(v: unknown): At | null {
  let s = String(v ?? '').trim();
  let time: string | null = null;
  const t = AT_TIME.exec(s);
  if (t) {
    if (+t[1]! > 23 || +t[2]! > 59) return null;
    time = `${pad(+t[1]!)}:${t[2]}`;
    s = s.slice(0, t.index).trim();
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return isNaN(fromYmd(s).getTime()) ? null : { once: s, time };
  const rule = parseRecurrence(s);
  if (!rule || rule.fromCompletion) return null;
  if (rule.unit === 'weekdays' && (rule.n ?? 1) !== 1) return null;
  if ((rule.unit === 'day' || rule.unit === 'week') && rule.n !== 1) return null;
  if (rule.unit === 'week') return null; // "every week": which day?
  if (rule.unit === 'month' && (rule.n !== 1 || !rule.dom || rule.dom > 31)) return null;
  if (rule.unit === 'year' && rule.month === undefined) return null;
  return { rule, time };
}

/** Does `at` fall on this date? Its time ('' when none), or null when it does not. */
export function atOn(at: At, date: string): string | null {
  const hit = 'once' in at ? at.once === date : ruleOn(at.rule, fromYmd(date));
  return hit ? at.time ?? '' : null;
}

function ruleOn(rule: Rule, d: Date): boolean {
  switch (rule.unit) {
    case 'day': return true;
    case 'weekdays': return rule.days.includes(d.getDay());
    case 'month': { const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); return d.getDate() === Math.min(rule.dom ?? 1, last); }
    case 'year': return d.getMonth() === rule.month && d.getDate() === (rule.dom ?? 1);
    case 'week': return false;
  }
}

/** Is `at` recurring (a routine) rather than one date? */
export const isRecurringAt = (at: At): boolean => 'rule' in at;

// ---------- periods ----------
// A period is named by its last day ("when is it done"): a week belongs to the month of its Sunday
// and is numbered by that month's Sundays, a season to the year of its last month. The id is the name
// of the plan file. Ids do not sort by time across kinds: compare periods by the end of their range.
export const PERIOD_KINDS = ['week', 'month', 'season', 'year', 'life'] as const;
/** "2027-01-W1" | "2027-01" | "2027-winter" | "2027" | "life" */
export type PeriodKind = typeof PERIOD_KINDS[number];
const SEASONS = ['winter', 'spring', 'summer', 'autumn'] as const; // Dec-Feb, Mar-May, Jun-Aug, Sep-Nov
const PERIOD_RE = /^(\d{4})(?:-(winter|spring|summer|autumn)|-(0[1-9]|1[0-2])(?:-W([1-5]))?)?$/;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The last days of life: a range that never ends compares as such. */
export const FOREVER = '9999-12-31';

/** The first and last date of a period, inclusive; null when it is not a period (also a W5 in a month
 * with four Sundays). */
export function periodRange(id: string): { from: string; to: string } | null {
  if (id === 'life') return { from: '0001-01-01', to: FOREVER };
  const m = PERIOD_RE.exec(id);
  if (!m) return null;
  const y = Number(m[1]);
  if (y < 1000) return null;
  const range = (from: Date, to: Date) => ({ from: ymd(from), to: ymd(to) });
  if (m[2]) { const k = SEASONS.indexOf(m[2] as typeof SEASONS[number]); return range(new Date(y, 3 * k - 1, 1), new Date(y, 3 * k + 2, 0)); }
  if (!m[3]) return { from: `${m[1]}-01-01`, to: `${m[1]}-12-31` };
  const month = Number(m[3]) - 1;
  if (!m[4]) return range(new Date(y, month, 1), new Date(y, month + 1, 0));
  const firstSunday = 1 + (7 - new Date(y, month, 1).getDay()) % 7;
  const sunday = new Date(y, month, firstSunday + 7 * (Number(m[4]) - 1));
  return sunday.getMonth() === month ? range(addDays(sunday, -6), sunday) : null;
}

export const periodKind = (id: string): PeriodKind | null =>
  (!periodRange(id) ? null : id === 'life' ? 'life' : /-W\d$/.test(id) ? 'week' : /^\d{4}$/.test(id) ? 'year' : /^\d{4}-\d{2}$/.test(id) ? 'month' : 'season');

/** The week of a date (Monday to Sunday): "2027-01-W1" for 28 Dec 2026 - 3 Jan 2027. */
export function weekOf(date: string): string {
  const d = fromYmd(date);
  const sunday = addDays(d, (7 - d.getDay()) % 7);
  return `${sunday.getFullYear()}-${pad(sunday.getMonth() + 1)}-W${Math.ceil(sunday.getDate() / 7)}`;
}

/** The period of a kind that a date belongs to. */
export function periodOf(kind: PeriodKind, date: string): string {
  const y = Number(date.slice(0, 4)), month = Number(date.slice(5, 7));
  switch (kind) {
    case 'week': return weekOf(date);
    case 'month': return date.slice(0, 7);
    case 'season': return `${month === 12 ? y + 1 : y}-${SEASONS[Math.floor((month % 12) / 3)]}`;
    case 'year': return date.slice(0, 4);
    case 'life': return 'life';
  }
}

/** The period n steps later (or earlier) of the same kind. Life has no other. */
export function shiftPeriod(id: string, n: number): string {
  const kind = periodKind(id);
  if (!kind || kind === 'life') return id;
  for (; n; n -= Math.sign(n)) {
    const r = periodRange(id)!;
    id = periodOf(kind, ymd(n > 0 ? addDays(fromYmd(r.to), 1) : addDays(fromYmd(r.from), -1)));
  }
  return id;
}

/** What people read: "W1 Jan", "January", "Winter", "2027", "Life"; with the year ("W1 Feb 2028") when
 * it is not this year's and `today` is not in it. */
export function periodLabel(id: string, today: string): string {
  const kind = periodKind(id), r = periodRange(id);
  if (!kind || !r) return id;
  if (kind === 'life') return 'Life';
  const year = id.slice(0, 4);
  if (kind === 'year') return year;
  const tail = year === today.slice(0, 4) || (r.from <= today && today <= r.to) ? '' : ` ${year}`;
  if (kind === 'season') return id[5]!.toUpperCase() + id.slice(6) + tail;
  const month = MONTHS[Number(id.slice(5, 7)) - 1]!;
  return (kind === 'month' ? month : `${id.slice(8)} ${month.slice(0, 3)}`) + tail;
}

/** The dates of a week, Monday first. */
export function weekDates(week: string): string[] {
  const r = periodKind(week) === 'week' ? periodRange(week) : null;
  return r ? WEEKDAYS.map((_, i) => ymd(addDays(fromYmd(r.from), i))) : [];
}

/** A running count of weeks, for taking turns (`rotate: weekly`): week numbers restart every month, turns
 * must not. 53 is the week of Monday 28 December 2026, as turns were counted before. */
export function weekCount(date: string): number {
  const d = fromYmd(date);
  const monday = addDays(d, -((d.getDay() + 6) % 7));
  return 53 + Math.round((monday.getTime() - new Date(2026, 11, 28).getTime()) / (7 * 864e5));
}

// ---------- a task's rhythm and pressure ----------
/** The rhythm fields as a task holds them: text as written. */
export interface RhythmFields {
  at?: string | null;
  deadline?: string | null;
  cadence?: string | null;
  aim?: string | null;
  days?: string[] | null;
  effort?: string | null;
  rotate?: string | null;
}
export const ROTATE = ['weekly', 'daily', 'each time'] as const;

/** The rhythm fields, parsed; a value that does not parse counts as absent. */
export interface Rhythm {
  at: At | null;
  deadline: string | null;
  cadence: number | null;
  aim: Aim | null;
  days: Weekday[] | null;
  effort: number | null;
  rotate: typeof ROTATE[number] | null;
}
export const rhythmOf = (t: RhythmFields): Rhythm => ({
  at: t.at ? parseAt(t.at) : null,
  deadline: t.deadline || null,
  cadence: t.cadence ? parseCadence(t.cadence) : null,
  aim: t.aim ? parseAim(t.aim) : null,
  days: t.days?.length ? parseDays(t.days) : null,
  effort: t.effort ? parseEffort(t.effort) : null,
  rotate: ROTATE.find(r => r === t.rotate) ?? null,
});

/** What happens if it waits (docs/product.md §3), in the order they win when several are set. */
export type Pressure = 'at' | 'deadline' | 'cadence' | 'aim' | 'none';
export const pressureOf = (r: Rhythm): Pressure => (r.at ? 'at' : r.deadline ? 'deadline' : r.cadence ? 'cadence' : r.aim ? 'aim' : 'none');

/** A routine: a pressure that repeats. Never done itself; its occurrences are, in plan files. */
export const isRoutine = (r: Rhythm): boolean => !!r.cadence || !!r.aim || (!!r.at && isRecurringAt(r.at));

/** The parts of the day a Space without slots plans for (shared/today.ts): morning, day (the main
 * part of the day, between morning and evening) and evening. */
export const DEFAULT_SLOTS = ['morning', 'day', 'evening'] as const;
/** The slot names a Space accepts: its own, or the default parts of the day. */
export const slotNames = (slots: Record<string, string>, weekend: Record<string, string>): string[] => {
  const own = Object.keys({ ...slots, ...weekend });
  return own.length ? own : [...DEFAULT_SLOTS];
};
