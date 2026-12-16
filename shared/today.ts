// The personal board's today (docs/product.md §7): where each of today's entries goes. Three lanes,
// left to right by how much they matter now: Now (what is on or next in this part of the day, must-dos, the efforts planned
// for this part of the day, what is left from a part that is over), Today (the parts of the day, then anytime to-dos) and Coming. An
// entry is in one lane only. Pure: the web app draws it (ui/dashboard.ts).
import { weekdayOf } from './rhythm.ts';
import { dueNow, type DayEntry, type DaySpace } from './day.ts';

/** A part of the day: "HH:MM" to "HH:MM" (end "24:00" for the last). */
export interface DayPart { name: string; label: string; start: string; end: string }

/** Parts when the person's primary Space names no slots (DEFAULT_SLOTS): day is the main part of
 * the day, between morning and evening. */
export const DEFAULT_PARTS: DayPart[] = [
  { name: 'morning', label: 'Morning', start: '00:00', end: '12:00' },
  { name: 'day', label: 'Day', start: '12:00', end: '17:00' },
  { name: 'evening', label: 'Evening', start: '17:00', end: '24:00' },
];

const pad = (s: string): string => s.padStart(5, '0');
const slotsOf = (sp: DaySpace | undefined, date: string): Record<string, string> => {
  if (!sp) return {};
  const weekend = ['sat', 'sun'].includes(weekdayOf(date));
  return weekend && Object.keys(sp.slotsWeekend).length ? sp.slotsWeekend : sp.slots;
};
const label = (name: string): string => (name.charAt(0).toUpperCase() + name.slice(1)).replace(/-/g, ' ');

/** The parts of a day from a Space's slots ("morning: 07:00-08:15"): each from its start to the
 * next one's, the first from midnight, the last to midnight. None: the default parts. */
export function partsOf(sp: DaySpace | undefined, date: string): DayPart[] {
  const slots = Object.entries(slotsOf(sp, date)).map(([name, r]) => ({ name, start: pad(r.split('-')[0]!) })).sort((a, b) => a.start.localeCompare(b.start));
  if (!slots.length) return DEFAULT_PARTS;
  return slots.map((s, i) => ({ name: s.name, label: label(s.name), start: i ? s.start : '00:00', end: slots[i + 1]?.start ?? '24:00' }));
}

/** When an entry starts: its time, or the start of its slot in its own Space. */
export function startOf(e: DayEntry, spaces: DaySpace[]): string | null {
  if (e.time) return pad(e.time);
  if (!e.slot) return null;
  const r = slotsOf(spaces.find(s => s.id === e.space), e.date)[e.slot];
  return r ? pad(r.split('-')[0]!) : null;
}

/** The part an entry belongs to: by its slot's name when the parts have it, else by when it starts. */
export function partOf(e: DayEntry, parts: DayPart[], spaces: DaySpace[]): DayPart | null {
  if (e.slot && !e.time) { const p = parts.find(x => x.name === e.slot); if (p) return p; }
  const t = startOf(e, spaces);
  return t ? parts.find(p => t >= p.start && t < p.end) ?? null : null;
}

/** Must be done today: a deadline today or passed, a key (`!`) plan line, or a p1 task. */
export const isMust = (e: DayEntry): boolean => !e.done && (dueNow(e) || e.important || e.task?.priority === 1);

export interface TodayLayout {
  /** timed entries (not done) on now or still to come in this part of the day, by start, each
   * with minutes until it starts (0: on now); none of those: the next timed entry, if any; never
   * one that starts more than SOON from now */
  next: { entry: DayEntry; inMinutes: number }[];
  /** must-dos; the efforts planned for the part of the day it is now; what is left from a part
   * that is over (or a timed task whose time has passed) */
  must: DayEntry[];
  current: DayPart | null;
  planned: DayEntry[];
  left: DayEntry[];
  /** all-day events */
  allDay: DayEntry[];
  /** the parts of the day with their entries, in order; `state` against now */
  parts: { part: DayPart; state: 'past' | 'now' | 'later'; entries: DayEntry[] }[];
  /** to-dos without a time or slot */
  anytime: DayEntry[];
  /** in the last part of the day: the anytime to-dos not done, moved to Now as "still today" */
  stillToday: DayEntry[];
}

/** How far ahead (minutes) something still to come counts as "now". */
export const SOON = 4 * 60;
const minutes = (hhmm: string): number => +hhmm.slice(0, 2) * 60 + +hhmm.slice(3, 5);

/** Today's entries (already the person's) by lane. `now`: "HH:MM". */
export function layoutToday(entries: DayEntry[], now: string, parts: DayPart[], spaces: DaySpace[]): TodayLayout {
  now = pad(now);
  const stateOf = (p: DayPart): 'past' | 'now' | 'later' => (now >= p.end ? 'past' : now >= p.start ? 'now' : 'later');
  const taken = new Set<DayEntry>();

  const allDay = entries.filter(e => e.event && !e.time);
  allDay.forEach(e => taken.add(e));

  // On or next: the timed entries not done that are on now (in any part) or start from now on in
  // this part of the day; none of those: the first one that starts later. What starts more than
  // SOON from now is not "now" whatever the part (at 00:30, a 15:45 meeting waits in Today).
  const current = parts.find(p => stateOf(p) === 'now') ?? null;
  const endOf = (e: DayEntry): string | null => (e.until && e.until.slice(0, 10) === e.date && e.until.length > 10 ? pad(e.until.slice(11, 16)) : null);
  const timed = entries.filter(e => e.time && !e.done && !taken.has(e)).sort((a, b) => pad(a.time!).localeCompare(pad(b.time!)));
  const isOn = (e: DayEntry): boolean => pad(e.time!) <= now && (endOf(e) ?? '') > now;
  const soon = (e: DayEntry): boolean => pad(e.time!) >= now && minutes(pad(e.time!)) - minutes(now) <= SOON;
  const upcoming = timed.filter(soon);
  let nx = timed.filter(e => isOn(e) || (soon(e) && !!current && pad(e.time!) < current.end));
  if (!nx.length) nx = upcoming.slice(0, 1);
  const next = nx.map(entry => ({ entry, inMinutes: Math.max(0, minutes(pad(entry.time!)) - minutes(now)) }));
  nx.forEach(e => taken.add(e));

  const must = entries.filter(e => !taken.has(e) && isMust(e));
  must.forEach(e => taken.add(e));

  // Efforts (a task or plan line, not an event, not done) planned for a part of the day: in Now
  // while it is that part, and after it, left over. A timed one whose time has passed is left too.
  const open = (e: DayEntry): boolean => !taken.has(e) && !e.done && !e.event;
  const planned = entries.filter(e => open(e) && !e.time && !!current && partOf(e, parts, spaces) === current);
  planned.forEach(e => taken.add(e));
  const left = entries.filter(e => {
    if (!open(e)) return false;
    if (e.time) return pad(e.time) < now;
    const p = partOf(e, parts, spaces);
    return !!p && stateOf(p) === 'past';
  });
  left.forEach(e => taken.add(e));

  const byPart = parts.map(part => ({ part, state: stateOf(part), entries: [] as DayEntry[] }));
  const anytime: DayEntry[] = [];
  for (const e of entries) {
    if (taken.has(e)) continue;
    const p = partOf(e, parts, spaces);
    const slot = p && byPart.find(x => x.part === p);
    if (slot) slot.entries.push(e); else anytime.push(e);
  }
  for (const x of byPart) x.entries.sort((a, b) => (startOf(a, spaces) ?? '99').localeCompare(startOf(b, spaces) ?? '99'));
  // The last part of the day is the last chance for what nobody planned: it joins Now.
  const lastPart = !!current && current === parts[parts.length - 1];
  const stillToday = lastPart ? anytime.filter(e => !e.done && !e.event) : [];
  return { next, must, current, planned, left, allDay, parts: byPart.filter(x => x.entries.length || x.state === 'now'), anytime: anytime.filter(e => !stillToday.includes(e)), stillToday };
}
