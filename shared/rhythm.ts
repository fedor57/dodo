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
/** A plan period: an ISO week "2026-W49", a month "2026-12" or a year "2026". */
export type PeriodKind = 'week' | 'month' | 'year';
export const PERIOD_RE = /^(\d{4})(?:-W(\d{2})|-(\d{2}))?$/;

export function periodKind(p: string): PeriodKind | null {
  const m = PERIOD_RE.exec(p);
  if (!m) return null;
  if (m[2]) return +m[2] >= 1 && +m[2] <= 53 ? 'week' : null;
  if (m[3]) return +m[3] >= 1 && +m[3] <= 12 ? 'month' : null;
  return 'year';
}

/** The ISO week of a date: "2026-W49". */
export function weekOf(date: string): string {
  const d = fromYmd(date);
  const thu = addDays(d, 3 - ((d.getDay() + 6) % 7)); // the week's Thursday decides the year
  const jan4 = new Date(thu.getFullYear(), 0, 4);
  const week = 1 + Math.round((thu.getTime() - addDays(jan4, -((jan4.getDay() + 6) % 7)).getTime()) / (7 * 864e5));
  return `${thu.getFullYear()}-W${pad(week)}`;
}

/** The dates of an ISO week, Monday first. */
export function weekDates(week: string): string[] {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m) return [];
  const jan4 = new Date(+m[1]!, 0, 4);
  const mon = addDays(jan4, -((jan4.getDay() + 6) % 7) + 7 * (+m[2]! - 1));
  return WEEKDAYS.map((_, i) => ymd(addDays(mon, i)));
}

/** The week, month and year a date belongs to. */
export const periodsOf = (date: string): { week: string; month: string; year: string } => ({ week: weekOf(date), month: date.slice(0, 7), year: date.slice(0, 4) });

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
