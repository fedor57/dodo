// Messages (docs/storage-format.md, Messages; docs/product.md §8): short notes for the family board ("Cutlets in the fridge",
// "Ella, your pass"), one file each in messages/. Not tasks: "done" means no longer relevant.
//
//   at:     when it is shown: a date or a recurrence phrase (as a task's `at`), with an optional
//           time window "HH:MM" or "HH:MM-HH:MM": "2026-12-04 18:05", "every sat 07:00-10:00"
//   until:  a one-off: shown until then ("YYYY-MM-DD[ HH:MM]"); a repeating one: the rule ends
//           after that date (like a routine's `until`)
//
// A one-off is removed when dismissed (and when it has expired, at the next change). A repeating
// one is dismissed for one day by a `done` plan line ("messages/ella-pass done 07:42"); the planner
// cancels a day with a `skipped` line and adds one with a line on another day, as for any `at`.
// Pure functions, no I/O: the server (board, MCP) and the UI decide what shows now the same way.
import { parseAt, atOn, weekOf, weekdayOf, isRecurringAt, type At } from './rhythm.ts';
import { isBad, linkTarget, type PlanLine } from './lines.ts';
import type { BoardMessage, Plan } from './types.ts';

export const MESSAGES = 'messages';
/** Default length of a one-off posted now without `until`: today and the next two days. */
export const DEFAULT_DAYS = 3;

/** `at` of a message: the day rule and the window in the day ("HH:MM"; null = from the start / to the end). */
export interface Show { at: At; from: string | null; to: string | null }

const WINDOW = /\s*-\s*(\d{1,2}):(\d{2})$/;
export function parseShow(v: unknown): Show | null {
  let s = String(v ?? '').trim();
  let to: string | null = null;
  const w = WINDOW.exec(s);
  if (w && /\d{1,2}:\d{2}$/.test(s.slice(0, w.index))) { // "07:00-10:00": a window, not a date's dash
    if (+w[1]! > 23 || +w[2]! > 59) return null;
    to = `${w[1]!.padStart(2, '0')}:${w[2]}`;
    s = s.slice(0, w.index);
  }
  const at = parseAt(s);
  return at ? { at, from: at.time, to } : null;
}

export const isRepeating = (m: Pick<BoardMessage, 'at'>): boolean => { const s = parseShow(m.at); return !!s && isRecurringAt(s.at); };

/** A message on show: the day it is for, its window (local stamps), and the plan line of that day
 * (repeating ones). */
export interface Showing {
  message: BoardMessage;
  date: string;
  /** "YYYY-MM-DD HH:MM"; null = since always */
  from: string | null;
  /** "YYYY-MM-DD HH:MM"; null = until removed */
  to: string | null;
}

const endOf = (stamp: string): string => (stamp.length > 10 ? stamp : `${stamp} 23:59`);
const addDays = (date: string, n: number): string => new Date(Date.parse(date + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
/** The end of a one-off posted on `date` with the default length. */
export const defaultUntil = (date: string): string => addDays(date, DEFAULT_DAYS - 1);

/** The window of a one-off message (null when it is repeating). */
export function oneOffWindow(m: BoardMessage): Showing | null {
  const s = parseShow(m.at);
  if (s && isRecurringAt(s.at)) return null;
  const date = s && 'once' in s.at ? s.at.once : null;
  const from = date ? `${date} ${s!.from ?? '00:00'}` : null;
  const to = m.until ? endOf(m.until) : date ? `${date} ${s!.to ?? '23:59'}` : null;
  return { message: m, date: date ?? (m.until ?? '').slice(0, 10), from, to };
}

/** Plan lines of a date that point to a message. */
function linesFor(m: BoardMessage, plans: Plan[], date: string): PlanLine[] {
  const p = plans.find(x => x.space === m.space && x.period === weekOf(date));
  return (p?.days[weekdayOf(date)] || []).filter((l): l is PlanLine => !isBad(l) && l.link && linkTarget(l.what) === m.id);
}

/** A repeating message on a date: its window, whether dismissed; null when it is not on that day. */
export function occurrence(m: BoardMessage, plans: Plan[], date: string): (Showing & { dismissed: boolean }) | null {
  const s = parseShow(m.at);
  if (!s || !isRecurringAt(s.at)) return null;
  const lines = linesFor(m, plans, date);
  if (lines.some(l => l.skipped !== null)) return null;
  const byRule = atOn(s.at, date) !== null && !(m.until && date > m.until.slice(0, 10));
  if (!byRule && !lines.length) return null;
  const from = lines.find(l => l.at && /^\d{2}:\d{2}$/.test(l.at))?.at ?? s.from ?? '00:00';
  const to = s.to && s.to > from ? s.to : '23:59'; // a start moved past the window: to the end of the day
  return { message: m, date, from: `${date} ${from}`, to: `${date} ${to}`, dismissed: lines.some(l => l.done !== null) };
}

/** The messages on show at `now` (local "YYYY-MM-DD HH:MM"), in file order. */
export function currentMessages(messages: BoardMessage[], plans: Plan[], now: string): Showing[] {
  const date = now.slice(0, 10);
  const out: Showing[] = [];
  for (const m of messages) {
    const w = isRepeating(m) ? occurrence(m, plans, date) : oneOffWindow(m);
    if (!w || ('dismissed' in w && w.dismissed)) continue;
    if ((w.from && now < w.from) || (w.to && now > w.to)) continue;
    out.push({ message: m, date: w.date, from: w.from, to: w.to });
  }
  return out;
}

/** `alert` of a message: when the modal and the beeping start (on the day it shows) and for how
 * many minutes. "07:45 30m", "7:45 1h", "07:45" (DEFAULT_ALERT minutes). */
export interface Alert { time: string; minutes: number }
export const DEFAULT_ALERT = 30;
export function parseAlert(v: unknown): Alert | null {
  const m = /^(\d{1,2}):(\d{2})(?:\s+(\d+)\s*(m|min|h))?$/.exec(String(v ?? '').trim());
  if (!m || +m[1]! > 23 || +m[2]! > 59) return null;
  const minutes = m[3] ? +m[3] * (m[4] === 'h' ? 60 : 1) : DEFAULT_ALERT;
  return minutes > 0 && minutes <= 24 * 60 ? { time: `${m[1]!.padStart(2, '0')}:${m[2]}`, minutes } : null;
}
export const alertText = (a: Alert): string => `${a.time} ${a.minutes % 60 === 0 ? `${a.minutes / 60}h` : `${a.minutes}m`}`;

const plusMinutes = (stamp: string, n: number): string => new Date(Date.parse(stamp.replace(' ', 'T') + ':00Z') + n * 60000).toISOString().slice(0, 16).replace('T', ' ');

/** Messages on show whose alert is on at `now`: its time on the day the message is for, for its
 * minutes (not past the message's own window). */
export const alerting = (showing: Showing[], now: string): Showing[] => showing.filter(x => {
  const a = parseAlert(x.message.alert);
  if (!a) return false;
  const from = `${now.slice(0, 10)} ${a.time}`;
  return now >= from && now < plusMinutes(from, a.minutes);
});

/** A one-off whose time has passed: removed at the next change of messages. */
export const isExpired = (m: BoardMessage, now: string): boolean => { const w = oneOffWindow(m); return !!w?.to && now > w.to; };

/** The board's columns: who a message is for. Everyone ('all') and nobody named (null) go to All. */
export const messageFor = (m: Pick<BoardMessage, 'who'>, email: string | null): boolean =>
  email ? Array.isArray(m.who) && m.who.some(w => w.toLowerCase() === email.toLowerCase()) : !Array.isArray(m.who);
