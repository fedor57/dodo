// Reminders: when a task's push comes, and how a dodo repeat reads as a Google Tasks recurrence.
// Shared by the server (server/reminders.ts mirrors tasks into Google Tasks) and the UI (the bell
// chip shows the moment). docs/storage-format.md, Task file: `remind`, `remind_at`.
import { parseRecurrence, fromYmd } from './dates.ts';

/** A person's default time of day, when nothing about the task gives one. */
export interface RemindDefaults { weekday: string; weekend: string }
export const REMIND_DEFAULTS: RemindDefaults = { weekday: '09:00', weekend: '10:00' };

/** What the moment depends on: the task's fields, in the API's or the file's form. */
export interface RemindFields {
  /** "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM" (a space is read too) */
  due: string | null;
  deadline: string | null;
  remindAt: string | null;
  slot: string | null;
}
/** The Space's named parts of the day: name -> "HH:MM-HH:MM". */
export interface RemindSlots { slots: Record<string, string>; slotsWeekend: Record<string, string> }

const isWeekend = (date: string): boolean => [0, 6].includes(fromYmd(date).getDay());
const TIME = /^\d{2}:\d{2}$/;

/** The start of a slot on a date ("HH:MM"), or null when the Space gives it no time. */
function slotStart(slot: string, date: string, s: RemindSlots): string | null {
  const range = (isWeekend(date) ? s.slotsWeekend[slot] ?? s.slots[slot] : s.slots[slot]) ?? '';
  const m = /^(\d{1,2}):(\d{2})/.exec(range.trim());
  return m ? `${m[1]!.padStart(2, '0')}:${m[2]}` : null;
}

/** When the push comes, "YYYY-MM-DD HH:MM" in the Space's time zone; null: no date to remind on.
 * The first rule that applies wins: remind_at with a date; due with a time; remind_at's time on the
 * due day; the start of the task's slot on the due day; the default time on the due day; with no
 * due, the deadline day (at remind_at's time or the default). */
export function remindMoment(t: RemindFields, s: RemindSlots, d: RemindDefaults = REMIND_DEFAULTS): string | null {
  const at = t.remindAt?.trim().replace('T', ' ') || null;
  if (at && at.length > 5) return at;
  const due = t.due?.replace(' ', 'T') || null;
  const day = due ? due.slice(0, 10) : t.deadline;
  if (!day) return null;
  if (due && due.length > 10) return `${day} ${due.slice(11, 16)}`;
  if (at && TIME.test(at)) return `${day} ${at}`;
  const fromSlot = due && t.slot ? slotStart(t.slot, day, s) : null;
  return `${day} ${fromSlot ?? (isWeekend(day) ? d.weekend : d.weekday)}`;
}

// ---------- recurrence ----------
export type GoogleDay = 'MONDAY' | 'TUESDAY' | 'WEDNESDAY' | 'THURSDAY' | 'FRIDAY' | 'SATURDAY' | 'SUNDAY';
const GDAYS: GoogleDay[] = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY']; // JS getDay() order

/** A Google Tasks recurrence rule (the Tasks MCP server's `recurrenceRule`). */
export interface GoogleRule {
  interval?: number;
  dailySchedule?: Record<string, never>;
  weeklySchedule?: { daysOfWeek: GoogleDay[] };
  monthlySchedule?: { dayOfMonth?: number; monthlyDayOfWeek?: { weekNumber: number; dayOfWeek: GoogleDay } };
  yearlySchedule?: Record<string, never>;
  endDate?: string;
  countLimit?: number;
}

/** A dodo repeat as a Google recurrence, from the current occurrence `due`; null when it has none:
 * "every!" (counted from completion) and phrases dodo cannot read are mirrored one occurrence at a
 * time instead. `until` ends the series. */
export function googleRule(repeat: string | null, due: string | null, until: string | null = null): GoogleRule | null {
  if (!repeat || !due) return null;
  const r = parseRecurrence(repeat);
  if (!r || r.fromCompletion) return null;
  const d = fromYmd(due.slice(0, 10));
  const end = until ? { endDate: until } : {};
  switch (r.unit) {
    case 'day': return { interval: r.n, dailySchedule: {}, ...end };
    case 'week': return { interval: r.n, weeklySchedule: { daysOfWeek: [GDAYS[d.getDay()]!] }, ...end };
    // dodo moves a weekday rule to the next listed day every week, whatever the number says
    case 'weekdays': return { interval: 1, weeklySchedule: { daysOfWeek: [...r.days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(i => GDAYS[i]!) }, ...end };
    // dodo puts a day past the month's end on its last day, as Google's -1 does
    case 'month': { const dom = r.dom ?? d.getDate(); return { interval: r.n, monthlySchedule: { dayOfMonth: dom >= 31 ? -1 : dom }, ...end }; }
    case 'year': return { interval: r.n, yearlySchedule: {}, ...end };
  }
}

const DAY_WORDS: Record<GoogleDay, string> = { MONDAY: 'mon', TUESDAY: 'tue', WEDNESDAY: 'wed', THURSDAY: 'thu', FRIDAY: 'fri', SATURDAY: 'sat', SUNDAY: 'sun' };
const ORD = (n: number): string => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

/** A Google recurrence as a dodo repeat phrase, when dodo has one for it (a Google task adopted
 * into dodo); null otherwise. */
export function repeatPhrase(g: GoogleRule): string | null {
  const n = g.interval && g.interval > 1 ? g.interval : 1;
  if (g.dailySchedule) return n > 1 ? `every ${n} days` : 'every day';
  if (g.weeklySchedule) {
    const days = g.weeklySchedule.daysOfWeek.filter(x => x in DAY_WORDS);
    if (n > 1) return days.length === 1 ? `every ${n} weeks` : null;
    return days.length === 5 && !days.includes('SATURDAY') && !days.includes('SUNDAY') ? 'every weekday' : `every ${days.map(x => DAY_WORDS[x]).join(',')}`;
  }
  if (g.monthlySchedule) {
    const dom = g.monthlySchedule.dayOfMonth;
    if (dom === -1 && n === 1) return 'every last day';
    if (dom && dom > 0) return n > 1 ? `every ${n} months` : `every ${ORD(dom)}`;
    return null;
  }
  if (g.yearlySchedule) return n > 1 ? `every ${n} years` : 'every year';
  return null;
}
