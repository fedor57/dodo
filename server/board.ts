// The wall board (server/board.md): server-rendered HTML for an E Ink
// screen of 2200 x 1650, in black and white. One page per state: the family day (All + a column per
// member), a person's week, and the night screen. Days come from shared/day.ts, like the web
// dashboards; this file decides what fits and draws it. Sizes are design pixels: 1rem = 10 px of
// the 2200 x 1650 design, scaled to the real screen.
import crypto from 'node:crypto';
import { localStamp } from './format.ts';
import { stateOf, boardsOf } from './api/shape.ts';
import { findBoard, type BoardSpace } from '../shared/boards.ts';
import { assembleDay, boardWho, detailOf, dueNow, forAll, type DayEntry, type DaySpace } from '../shared/day.ts';
import { addDays, fromYmd, ymd, MON_SHORT, WD_SHORT, WD_LONG } from '../shared/dates.ts';
import type { WeatherNow } from './weather.ts';
import type { BoardMessage } from '../shared/types.ts';
import type { Space } from './store.ts';
import type { App, BoardConfig, BoardKind, BoardLayout } from './types.ts';
import { alerting, currentMessages, messageFor, type Showing } from '../shared/messages.ts';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const shift = (d: string, n: number): string => ymd(addDays(fromYmd(d), n));
const wd = (d: string): string => WD_SHORT[fromYmd(d).getDay()]!;
const daysFrom = (today: string, d: string): number => Math.round((fromYmd(d).getTime() - fromYmd(today).getTime()) / 864e5);
/** A day in a text: the weekday within a week of today, else the date ("5 Jan"). */
export const dayLabel = (d: string, today: string): string =>
  (Math.abs(daysFrom(today, d)) < 7 ? wd(d) : `${fromYmd(d).getDate()} ${MON_SHORT[fromYmd(d).getMonth()]}`);
/** A deadline to come, after "due": the weekday within a week, then "in 2 weeks" (the nearest
 * week), from about two months on the date. */
export function dueLabel(d: string, today: string): string {
  const n = daysFrom(today, d), weeks = Math.round(n / 7);
  return n < 7 || weeks > 8 ? dayLabel(d, today) : weeks === 1 ? 'in a week' : `in ${weeks} weeks`;
}
const longDate = (d: string): string => `${WD_LONG[fromYmd(d).getDay()]}, ${fromYmd(d).getDate()} ${MONTHS[fromYmd(d).getMonth()]}`;
const sundayOf = (d: string): string => shift(d, (7 - fromYmd(d).getDay()) % 7);

// ---------- the board's data ----------

/** What one page of a board is drawn from. */
export interface BoardDay {
  board: BoardConfig;
  home: Space;
  spaces: DaySpace[];
  /** the family Space's local date and time */
  today: string;
  now: string;
  /** columns: All, then the family Space's members in space.yaml order */
  columns: { email: string | null; name: string }[];
  /** messages of the board's Spaces on show now (the family Space's first) */
  messages: Showing[];
  /** of those, the ones whose alert is on now: a modal over the page, beeping */
  alerts: Showing[];
  names: Map<string, string>;
}

/** The Spaces of a device's board (shared/boards.ts): the board's own Space first, then the other
 * Spaces it names, only shared ones: a personal Space never shows on the wall. */
export const boardSpaces = (app: App, b: BoardConfig): Space[] => {
  const all: BoardSpace[] = app.spaces.map(s => ({ id: s.id, members: s.data.space.members, boards: boardsOf(s), boardList: [] }));
  const def = findBoard(all, b.board ?? b.space ?? '');
  const home = def && app.spaces.find(s => s.id === def.space);
  if (!def || !home) return [];
  const ids = def.spaces === 'all' ? all.map(s => s.id) : def.spaces;
  return [home, ...ids.flatMap(id => app.spaces.filter(s => s.id === id && s !== home && s.data.space.members.length > 1))];
};

export function boardDay(app: App, b: BoardConfig): BoardDay | null {
  const [home, ...rest] = boardSpaces(app, b);
  if (!home) return null;
  const states = [home, ...rest].map(s => stateOf(s, 'viewer'));
  const spaces: DaySpace[] = states.map(s => ({ id: s.id, timezone: s.timezone, members: s.members, slots: s.slots, slotsWeekend: s.slotsWeekend, tasks: s.tasks, plans: s.plans, events: s.events }));
  const now = localStamp(home.data.space.timezone);
  const names = new Map<string, string>();
  for (const s of [...states].reverse()) for (const m of s.members) names.set(m.email.toLowerCase(), m.name);
  const messages = currentMessages(states.flatMap(s => s.messages), states.flatMap(s => s.plans), now);
  return {
    board: b, home, spaces, today: now.slice(0, 10), now,
    columns: [{ email: null, name: 'All' }, ...home.data.space.members.map(m => ({ email: m.email, name: m.name }))],
    messages, alerts: alerting(messages, now), names,
  };
}

/** The family's entries of a date, each with who it is for on this board. */
function entriesOn(d: BoardDay, date: string, carry: boolean): DayEntry[] {
  return assembleDay(d.spaces, date, d.today, { carry }).map(e => ({ ...e, who: boardWho(e, d.spaces, d.home.id) }));
}
const inColumn = (email: string | null) => (e: Pick<DayEntry, 'who'>): boolean =>
  email ? Array.isArray(e.who) && e.who.some(w => w.toLowerCase() === email.toLowerCase()) : forAll(e);

/** The entry a tap on the board means: by its key, among today's entries. */
export function findEntry(d: BoardDay, key: string): DayEntry | undefined {
  return entriesOn(d, d.today, true).find(e => e.key === key);
}

/** Is it the quiet time of the night ("22:00-06:30")? */
export function isNight(b: BoardConfig, now: string): boolean {
  const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(b.night || '22:00-06:30');
  if (!m) return false;
  const pad = (h: string, mm: string) => `${h.padStart(2, '0')}:${mm}`;
  const from = pad(m[1]!, m[2]!), to = pad(m[3]!, m[4]!), t = now.slice(11, 16);
  return from <= to ? t >= from && t < to : t >= from || t < to;
}

/** A tap at night wakes the board for this long; every tap (any request but an automatic one)
 * starts it again. */
export const WAKE_MS = 5 * 60000;

/** At night: asleep (the night screen) unless woken, and when an awake page should look again. */
export function nightState(night: boolean, awakeUntil: number, nowMs: number): { asleep: boolean; refresh?: number } {
  if (!night) return { asleep: false };
  const left = awakeUntil - nowMs;
  return left > 0 ? { asleep: false, refresh: Math.ceil(left / 1000) + 2 } : { asleep: true };
}

// ---------- sizes (rem = 10 design px) ----------

const H = { screen: 165, header: 15, head: 7, pad: 2.4, gap: 1.2, line: 4.2, band: 1.6 };
const BOX = { half: 7.4, std: 11.6, big: 17 };
type Size = keyof typeof BOX;

function sizeOf(e: DayEntry, compact: boolean): Size {
  if (e.effort !== null && e.effort <= 20) return 'half';
  if (e.effort !== null && e.effort > 60 && !compact) return 'big';
  return 'std';
}
const titleOf = (e: DayEntry): string => e.name || (e.title.length > 40 ? e.title.replace(/\s*\([^()]*\)\s*$/, '') || e.title : e.title);
/** Lines a title takes in a box of `width` design px (about 0.56 em a character at 40 px). */
const titleLines = (e: DayEntry, width: number): number => (e.name ? 1 : Math.min(2, Math.ceil(titleOf(e).length / Math.max(6, Math.floor((width - 70) / 22)))));
/** tight (the split layout): a box is as tall as its text, at least a half box. */
function boxHeight(e: DayEntry, width: number, compact: boolean, shrunk = false, tight = false): number {
  const lines = titleLines(e, width);
  const natural = 2.4 + (lines > 1 ? 9 : 4.8) + (shrunk ? 0 : (e.time ? 3.6 : 0) + (hasRest(e, compact) ? 3.6 : 0));
  return Math.max(shrunk || tight ? BOX.half : BOX[sizeOf(e, compact)], natural) + H.gap;
}
/** A box's own line for the time ("17:00–18:00"), and the rest of its detail line. */
function timeAndRest(e: DayEntry, today = e.date): { time: string; rest: string } {
  const d = detailOf({ ...e, time: null }, x => dayLabel(x, today), x => dueLabel(x, today));
  const till = e.time ? /^till ([^·]*?)(?: · |$)/.exec(d) : null;
  return { time: e.time ? (till ? `${e.time}–${till[1]}` : e.time) : '', rest: till ? d.slice(till[0].length) : d };
}
/** Has a box a detail line under its time? (compact: the week, where everyone's names show) */
const hasRest = (e: DayEntry, compact: boolean): boolean => !!timeAndRest(e).rest || (Array.isArray(e.who) && e.who.length > (compact ? 0 : 1));

/** What of a band is shown in a column: boxes (some shrunk), list lines, and what is left out. */
interface Fit { boxes: { e: DayEntry; shrunk: boolean }[]; lines: DayEntry[]; moreBoxes: number; moreLines: number; height: number }

/** Cut a band to a height (server/board.md, Fitting): list lines beyond 4 → "+N"; done boxes shrink to
 * half; then list lines go; then the last boxes, behind "+N more". */
function fitBand(boxes: DayEntry[], lines: DayEntry[], width: number, max: number, compact = false, tight = false): Fit {
  const f: Fit = { boxes: boxes.map(e => ({ e, shrunk: false })), lines: lines.slice(0, 4), moreBoxes: 0, moreLines: Math.max(0, lines.length - 4), height: 0 };
  const height = (): number => {
    const b = f.boxes.reduce((n, x) => n + boxHeight(x.e, width, compact, x.shrunk, tight), 0);
    const l = (f.lines.length + (f.moreLines ? 1 : 0)) * H.line;
    return (f.boxes.length || f.lines.length ? H.band : 0) + b + l + (f.moreBoxes ? BOX.half + H.gap : 0);
  };
  max -= 0.8; // slack for rounding on the device
  if (height() > max) for (const x of f.boxes) if (x.e.done) x.shrunk = true;
  while (height() > max && f.lines.length) { f.lines.pop(); f.moreLines++; }
  while (height() > max && f.boxes.length) { f.boxes.pop(); f.moreBoxes++; }
  f.height = height();
  return f;
}

// ---------- drawing ----------

interface Ctx { d: BoardDay; details: string[]; back: string; canCheck: (e: DayEntry) => boolean }

const kindOf = (d: BoardDay, space: string): BoardKind => d.board.kinds?.[space] ?? (space === d.home.id ? 'home' : 'personal');
const whoNames = (d: BoardDay, e: DayEntry): string => (Array.isArray(e.who) ? e.who.map(w => d.names.get(w.toLowerCase()) ?? w).join(', ') : 'Everyone');

/** "●●●○○ 3/5" for a weekly count aim; the detail line otherwise. */
/** Who an item is for, by name: never, when several people (true), or always (even one). */
type WithWho = boolean | 'always';
const whoLabel = (c: Ctx, e: DayEntry, w: WithWho): string => (w && Array.isArray(e.who) && e.who.length > (w === 'always' ? 0 : 1) ? whoNames(c.d, e) : '');

function detailText(c: Ctx, e: DayEntry, withWho: WithWho): string {
  let detail = timeAndRest(e, c.d.today).rest;
  if (e.aim?.unit === 'count' && e.aim.target <= 7) detail = detail.replace(/^(\d+)\/(\d+) this week/, `${'●'.repeat(Math.min(e.aim.done, e.aim.target))}${'○'.repeat(Math.max(0, e.aim.target - e.aim.done))} $1/$2`);
  const who = whoLabel(c, e, withWho);
  return [detail, who].filter(Boolean).join(' · ');
}

/** A details dialog's content (shown by the page's script when a box or line is tapped). */
function details(c: Ctx, e: DayEntry): number {
  const t = e.task, ev = e.event;
  const notes = (t?.description || '').trim().split('\n').slice(0, 6).join('\n').slice(0, 400);
  const facts = [
    e.time && `At ${e.time}`, e.slot && !e.time && `In the ${e.slot}`, `For ${whoNames(c.d, e)}`,
    // the exact date too: "due 5 Jan, in 2 weeks"
    detailOf({ ...e, time: null }, x => dayLabel(x, c.d.today), x => [...new Set([dayLabel(x, c.d.today), dueLabel(x, c.d.today)])].join(', ')), ev?.location, e.note,
    t?.source?.type === 'link' ? 'From a link' : t?.source?.type, ev && 'From the calendar',
  ].filter(Boolean);
  // Done / undo: a circle before the title, far from Close
  c.details.push(`<div class="dhead">${c.canCheck(e) ? doneForm(c, e, e.done ? 'Undo' : 'Done', `check${e.done ? ' on' : ''}`) : ''}<h2>${esc(e.title)}</h2></div><p class="facts">${facts.map(esc).join('<br>')}</p>${notes ? `<p class="notes">${esc(notes)}</p>` : ''}
    <div class="dlg-foot"><button class="btn" data-close autofocus>Close</button></div>`);
  return c.details.length - 1;
}

const doneForm = (c: Ctx, e: DayEntry, label: string, cls: string): string =>
  `<form method="post" action="/board/done"><input type="hidden" name="key" value="${esc(e.key)}">${e.task?.due ? `<input type="hidden" name="due" value="${esc(e.task.due.date)}">` : ''}<input type="hidden" name="back" value="${esc(c.back)}"><button class="${cls}" aria-label="${esc(label)}">${cls.startsWith('check') ? '' : esc(label)}</button></form>`;

function box(c: Ctx, e: DayEntry, opts: { shrunk?: boolean; withWho?: WithWho; compact?: boolean } = {}): string {
  const must = !e.done && (e.important || dueNow(e));
  const cls = ['box', `k-${kindOf(c.d, e.space)}`, `s-${opts.shrunk ? 'half' : sizeOf(e, !!opts.compact)}`, e.done && 'done', must && 'must', e.from && !e.done && !must && 'carried'].filter(Boolean).join(' ');
  // title, then the time on its own line ("17:00–18:00"), then the rest (place, status, who)
  const time = opts.shrunk ? '' : timeAndRest(e).time;
  const detail = opts.shrunk ? '' : detailText(c, e, opts.withWho ?? false);
  const i = details(c, e);
  return `<div class="${cls}"><div class="band"></div><div class="main" data-d="${i}">
      <div class="title${e.name ? ' named' : ''}" lang="${/[\u0400-\u04FF]/.test(titleOf(e)) ? 'ru' : 'en'}"><span class="tt">${esc(titleOf(e))}</span></div>
      ${time ? `<div class="tline">${esc(time)}</div>` : ''}${detail ? `<div class="detail">${esc(detail)}</div>` : ''}</div></div>`;
}

/** A list line: [weekday] [time] title [who]. */
function listLine(c: Ctx, e: DayEntry, o: { day?: boolean; time?: boolean; who?: WithWho } = {}): string {
  const who = whoLabel(c, e, o.who ?? false);
  return `<div class="line${e.done ? ' done' : ''}" data-d="${details(c, e)}">${o.day ?? true ? `<span class="day">${esc(wd(e.date))}</span>` : ''}${(o.time ?? true) && e.time ? `<span class="ltime">${esc(e.time)}</span>` : ''}<span class="lt">${esc(e.name || e.title)}</span>${who ? `<span class="lwho">${esc(who)}</span>` : ''}</div>`;
}

function message(c: Ctx, x: Showing): string {
  const m = x.message;
  c.details.push(`<div class="dhead"><form method="post" action="/board/dismiss"><input type="hidden" name="space" value="${esc(m.space)}"><input type="hidden" name="id" value="${esc(m.id)}"><input type="hidden" name="date" value="${esc(x.date)}"><input type="hidden" name="back" value="${esc(c.back)}"><button class="check" aria-label="No longer relevant"></button></form><h2>${esc(m.title)}</h2></div>${m.by ? `<p class="facts">— ${esc(m.by)}</p>` : ''}
    <div class="dlg-foot"><button class="btn" data-close autofocus>Close</button></div>`);
  return `<div class="box msg s-half"><div class="main" data-d="${c.details.length - 1}"><div class="mstrip">${esc(msgStrip(c.d, m))}</div><div class="title"><span class="tt">${esc(m.title)}</span></div></div></div>`;
}

/** A message's strip: who posted it, to whom ("Alex → Ella", "→ All"). */
const msgStrip = (d: BoardDay, m: BoardMessage): string =>
  `${m.by ? `${m.by} ` : ''}→ ${Array.isArray(m.who) ? m.who.map(w => d.names.get(w.toLowerCase()) ?? w).join(', ') : 'All'}`;

/** A message box's height in a column of `width` design px: its strip, then one or two lines of
 * 50 px text (about 29 px a character). */
const msgHeight = (x: Showing, width: number): number =>
  4.2 + 2.4 + 6 * Math.min(2, Math.ceil([...x.message.title].length / Math.max(6, Math.floor((width - 50) / 29))));

const more = (n: number, what: string): string => (n ? `<div class="more">+${n} ${what}</div>` : '');
const bandHtml = (c: Ctx, f: Fit, withWho: WithWho, compact = false, withDay = true): string =>
  f.boxes.map(x => box(c, x.e, { shrunk: x.shrunk, withWho, compact })).join('') + (f.moreBoxes ? `<div class="box more-box s-half"><div class="main"><div class="title"><span class="tt">+${f.moreBoxes} more</span></div></div></div>` : '')
  + f.lines.map(e => listLine(c, e, { day: withDay, who: withWho })).join('') + more(f.moreLines, 'more');

/** The split layout's first row of the All column: the date box and, beside it, the weather box. */
function dayBoxes(t0: string, w: WeatherNow | null): string {
  const d = fromYmd(t0);
  return `<div class="dayrow"><div class="datebox"><div class="dday">${esc(WD_LONG[d.getDay()])}</div><div class="ddate">${d.getDate()} ${esc(MONTHS[d.getMonth()])}</div></div>${weatherBox(w)}</div>`;
}

// The sky as black line drawings: colour emoji (white clouds, a pale sun) turn light grey on the
// E Ink screen and nearly vanish. Keyed by the emoji weather.ts gives.
const CLOUD = '<path d="M7 18.5h10.5a4 4 0 0 0 .3-8 6 6 0 0 0-11.5 1.3A3.4 3.4 0 0 0 7 18.5z"/>';
const SMALL_CLOUD = '<path d="M6.5 15h9.5a3.4 3.4 0 0 0 .3-6.8 5.2 5.2 0 0 0-10 1.2A2.9 2.9 0 0 0 6.5 15z"/>';
const SKY_SVG: Record<string, string> = {
  '☀️': '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.6M12 18.9v2.6M2.5 12h2.6M18.9 12h2.6M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>',
  '🌙': '<path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z"/>',
  '⛅': '<circle cx="8.5" cy="8.5" r="3.2"/><path d="M8.5 2.3v1.6M2.3 8.5h1.6M4.1 4.1l1.1 1.1M12.9 4.1l-1.1 1.1"/><path d="M9 20h9.5a3.4 3.4 0 0 0 .3-6.8 5.2 5.2 0 0 0-10 1.2A2.9 2.9 0 0 0 9 20z" fill="#fff"/>',
  '☁️': CLOUD,
  '🌫️': '<path d="M3.5 8h17M5.5 12h13M3.5 16h17M7.5 20h9"/>',
  '🌦️': SMALL_CLOUD + '<path d="M9 18.2v1.6M13 18.2v1.6"/>',
  '🌧️': SMALL_CLOUD + '<path d="M8.5 17.5l-1.2 3.5M12.5 17.5l-1.2 3.5M16.5 17.5l-1.2 3.5"/>',
  '🌨️': SMALL_CLOUD + '<path d="M8 19h.01M12 18h.01M16 19h.01M10 21.5h.01M14 21.5h.01" stroke-width="2.6"/>',
  '⛈️': SMALL_CLOUD + '<path d="M12.5 15.5l-2.5 4h3.5l-2 3.5" />',
};
const skyIcon = (sky: string | null): string => {
  const svg = sky ? SKY_SVG[sky] : undefined;
  return svg ? `<svg class="sky" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-label="${esc(sky)}">${svg}</svg>` : sky ? `<span class="sky">${esc(sky)}</span>` : '';
};

/** The weather in a box: the sky and the temperature now, the day's range, the first rain. */
function weatherBox(w: WeatherNow | null): string {
  if (!w) return '';
  return `<div class="wbox"><div class="wtemp">${skyIcon(w.sky)}${w.temp}°</div><div class="wline">${w.max}°/${w.min}°</div>${w.rainFrom ? `<div class="wline">☂ ${esc(w.rainFrom)}</div>` : ''}</div>`;
}

function weatherHtml(w: WeatherNow | null): string {
  if (!w) return '';
  return `<div class="weather"><div class="wnow">${w.temp}°${w.rainFrom ? ` <span class="rain">☂ ${esc(w.rainFrom)}</span>` : ''}</div><div class="wsub">max ${w.max}° · min ${w.min}° · ${esc(w.updated)}</div></div>`;
}

/** What of a family column is shown (like the web Board): messages, today's
 * Schedule boxes, today's To do boxes, then Tomorrow (lines with times) and Coming up (the days
 * after, lines with the weekday, no times), cut to the height. */
interface Lines { lines: DayEntry[]; more: number }
interface Flow { msgs: Showing[]; moreMsgs: number; boxes: { e: DayEntry; shrunk: boolean }[]; moreBoxes: number; tomorrow: Lines; coming: Lines }

const LIST = { head: 4.4, pad: 1.6 }; // a Tomorrow / Coming up box: its label, and its border and padding
const listsHeight = (l: Lines): number => (l.lines.length ? LIST.head + LIST.pad + (l.lines.length + (l.more ? 1 : 0)) * H.line + H.gap : 0);
const take = (lines: DayEntry[], n: number): Lines => ({ lines: lines.slice(0, n), more: Math.max(0, lines.length - n) });

/** tight (the split layout): boxes as tall as their text, and today's boxes before the lines of
 * the next days. */
function fitFlow(msgs: Showing[], boxes: DayEntry[], tomorrow: DayEntry[], coming: DayEntry[], width: number, max: number, tight = false): Flow {
  const f: Flow = { msgs: msgs.slice(0, 2), moreMsgs: Math.max(0, msgs.length - 2), boxes: boxes.map(e => ({ e, shrunk: false })), moreBoxes: 0, tomorrow: take(tomorrow, 6), coming: take(coming, 8) };
  const height = (): number =>
    f.msgs.reduce((n, a) => n + msgHeight(a, width) + H.gap, 0) + (f.moreMsgs ? H.line : 0)
    + f.boxes.reduce((n, x) => n + boxHeight(x.e, width, false, x.shrunk, tight), 0) + (f.moreBoxes ? BOX.half + H.gap : 0)
    + listsHeight(f.tomorrow) + listsHeight(f.coming);
  const cut = (l: Lines, keep: number): void => { while (height() > max && l.lines.length > keep) { l.lines.pop(); l.more++; } if (!l.lines.length) l.more = 0; };
  max -= 0.8; // slack for rounding on the device
  if (height() > max) for (const x of f.boxes) if (x.e.done) x.shrunk = true;
  cut(f.coming, tight ? 0 : 2);
  cut(f.tomorrow, tight ? 0 : 2);
  while (height() > max && f.boxes.length) { f.boxes.pop(); f.moreBoxes++; }
  cut(f.coming, 0);
  cut(f.tomorrow, 0);
  return f;
}

function listBox(c: Ctx, label: string, l: Lines, o: { day: boolean; time: boolean; who: WithWho }): string {
  if (!l.lines.length) return '';
  return `<div class="coming"><div class="clabel">${esc(label)}</div>${l.lines.map(e => listLine(c, e, o)).join('')}${more(l.more, 'more')}</div>`;
}

/** Where a column of the family day goes: its grid column and rows, the design px it has (before
 * the zoom), and the zoom of its text. */
interface Place { c: number; r: number; span: number; width: number; height: number; zoom: number; dayBoxes?: boolean }
/** The split layout's headings (names, days): tall, to be seen from afar and tapped. */
const SPLIT_HEAD = 10;
/** The split layout's default scale, and its bounds. */
const SCALE = { normal: 1.33, min: 1, max: 1.6 };
const scaleOf = (b: BoardConfig): number => (typeof b.scale === 'number' && b.scale >= SCALE.min && b.scale <= SCALE.max ? b.scale : SCALE.normal);
// The date and weather boxes on top of the All column (split), with their gap, in rem at zoom 1.3;
// they keep that real size whatever the scale (the date must fit the column).
const DAY_BOXES = 15.8, DAY_ZOOM = 1.3;

/** The family day's grid (BoardConfig.layout): "columns" puts All and each member side by side
 * under the header; "split" has no header, gives All the full height (the date and the weather
 * on top) and the members cells of two columns (column-major, in space.yaml order), with
 * everything in the cells `zoom` times larger. Heights here exclude the cell's top padding. */
function familyGrid(n: number, layout: BoardLayout, zoom: number): { places: Place[]; rows: number[] } {
  if (layout !== 'split' || n < 3) {
    const rowsH = H.screen - H.header - H.pad; // the grid's rows: head + cell
    const cell = rowsH - H.head;
    return { places: Array.from({ length: n }, (_, i) => ({ c: i + 1, r: 1, span: 1, width: 2200 / n, height: cell - 1.6, zoom: 1 })), rows: [H.head, cell] };
  }
  const rowsH = H.screen - 1 - H.pad; // head + cell + head + cell
  const head = SPLIT_HEAD, members = n - 1, cols = 1 + Math.ceil(members / 2);
  const cell = (rowsH - 2 * head) / 2, width = 2200 / cols;
  const fit = (h: number): number => h / zoom - 1.6;
  return {
    places: [{ c: 1, r: 1, span: 3, width: width / zoom, height: fit(2 * cell + head) - DAY_BOXES * DAY_ZOOM / zoom, zoom, dayBoxes: true },
      ...Array.from({ length: members }, (_, i) => ({ c: 2 + Math.floor(i / 2), r: 1 + 2 * (i % 2), span: 1, width: width / zoom, height: fit(cell), zoom }))],
    rows: [head, cell, head, cell],
  };
}

/** The family day: All and a column per member, each one flow (as the web Board). */
export function renderFamily(d: BoardDay, weather: WeatherNow | null, opts: { refresh?: number } = {}): string {
  const c: Ctx = { d, details: [], back: '/board', canCheck: e => e.date === d.today };
  const t0 = d.today;
  const today = entriesOn(d, t0, true);
  const later = Array.from({ length: 6 }, (_, i) => shift(t0, i + 1)).flatMap(date => entriesOn(d, date, false))
    .filter(e => !e.continued && (e.band === 'schedule' || e.date <= sundayOf(t0)));
  const layout = d.board.layout ?? 'columns';
  const zoom = scaleOf(d.board);
  const { places, rows } = familyGrid(d.columns.length, layout, zoom);
  const header = !places[0]!.dayBoxes;
  const lastCol = Math.max(...places.map(p => p.c));

  const grid = d.columns.map((col, i) => {
    const p = places[i]!;
    const mine = today.filter(inColumn(col.email));
    // carried over: at most 3 per person, the latest first; the rest are left out
    const tooMany = mine.filter(e => e.from && e.date === t0 && !e.done && e.from < t0).sort((a, b) => b.from!.localeCompare(a.from!)).slice(3);
    const shown = mine.filter(e => !tooMany.includes(e));
    const msgs = d.messages.filter(x => messageFor(x.message, col.email));
    const next = later.filter(inColumn(col.email)), t1 = shift(t0, 1);
    const f = fitFlow(msgs, [...shown.filter(e => e.band === 'schedule'), ...shown.filter(e => e.band === 'todo')], next.filter(e => e.date === t1), next.filter(e => e.date > t1), p.width, p.height, p.zoom !== 1);
    const cls = [p.c === lastCol && 'last', p.r > 1 && 'lower', p.zoom !== 1 && 'zoomed'].filter(Boolean).map(x => ` ${x}`).join('');
    const at = (r: number, span = 1): string => `data-c="${p.c}" data-r="${r}"${span > 1 ? ` data-span="${span}"` : ''}`;
    const headLink = `/board/week${col.email ? `?person=${encodeURIComponent(col.email)}` : ''}`;
    return `<a class="colhead${cls}" href="${esc(headLink)}" data-go="${esc(headLink)}" ${at(p.r)}>${esc(col.name)}</a>
      <div class="cell flow${cls}" data-go="${esc(headLink)}" ${at(p.r + 1, p.span)}>${p.dayBoxes ? dayBoxes(t0, weather) : ''}${f.msgs.map(a => message(c, a)).join('')}${more(f.moreMsgs, 'messages')}`
      + f.boxes.map(x => box(c, x.e, { shrunk: x.shrunk, withWho: !col.email })).join('')
      + (f.moreBoxes ? `<div class="box more-box s-half"><div class="main"><div class="title"><span class="tt">+${f.moreBoxes} more</span></div></div></div>` : '')
      + listBox(c, 'Tomorrow', f.tomorrow, { day: false, time: true, who: !col.email }) + listBox(c, 'Coming up', f.coming, { day: true, time: false, who: !col.email }) + '</div>';
  }).join('');

  const body = `${header ? `<header><div class="date">${esc(longDate(t0))}</div>${weatherHtml(weather)}</header>` : ''}
    <main class="grid${layout === 'split' ? ' split' : ''}${header ? '' : ' nohead'}">${grid}</main>`;
  return page(body, c, gridCss(lastCol, rows) + `[data-span="3"]{grid-row-end:span 3}[data-span="4"]{grid-row-end:span 4}.cell.zoomed{zoom:${zoom}}.dayrow{zoom:${(DAY_ZOOM / zoom).toFixed(4)}}`, { refresh: opts.refresh ?? 1800, refreshTo: '/board?auto=1' });
}

/** A person's week (or everyone's): yesterday, today and the next 5 days. Back to the family view
 * after 3 minutes without a touch. */
export function renderWeek(d: BoardDay, person: string | null, opts: { refresh?: number; weather?: WeatherNow | null } = {}): string {
  if ((d.board.layout ?? 'columns') === 'split') return renderWeekSplit(d, person, opts);
  const back = `/board/week${person ? `?person=${encodeURIComponent(person)}` : ''}`;
  const c: Ctx = { d, details: [], back, canCheck: e => e.date === d.today };
  const days = Array.from({ length: 7 }, (_, i) => shift(d.today, i - 1));
  const title = person ? `${d.names.get(person.toLowerCase()) ?? person}’s week` : 'The family’s week';
  const who: WithWho = person ? false : 'always';
  const width = 2200 / 7, avail = H.screen - H.header - H.head - H.pad;
  const cols = days.map((date, i) => {
    const day = entriesOn(d, date, false).filter(e => !person || inColumn(person)(e));
    // every item of its day is a box (the schedule, then the to-dos); what does not fit: "+N more"
    const f = fitBand([...day.filter(e => e.band === 'schedule'), ...day.filter(e => e.band === 'todo')], [], width, avail, true);
    // weekends lightly shaded; a fat line after Sunday, between two weeks
    const dow = fromYmd(date).getDay(), we = dow === 0 || dow === 6 ? ' weekend' : '', end = dow === 0 && i < 6 ? ' weekend-end' : '';
    return `<div class="colhead${date === d.today ? ' today' : ''}${we}" data-c="${i + 1}" data-r="1">${esc(date === d.today ? 'Today' : wd(date))} <span class="dnum">${fromYmd(date).getDate()}</span></div>
      <div class="cell${date === d.today ? ' today' : ''}${we}${end}${i === 6 ? ' last' : ''}" data-c="${i + 1}" data-r="2">${bandHtml(c, f, who, true)}</div>`;
  }).join('');
  const body = `<header data-go="/board"><div class="date">${esc(title)}</div><a class="btn backbtn" href="/board" data-go="/board">← All</a></header>
    <main class="grid week" data-go="/board">${cols}</main>`;
  return page(body, c, gridCss(7, [H.head, avail]), { refresh: Math.min(300, opts.refresh ?? 300), refreshTo: `${back}${person ? '&' : '?'}auto=1`, idleHome: 180 });
}

/** The split layout's week: no header, today and the next 5 days in two rows of three, each day
 * headed by its weather. Whose week it is and the way back to the family day: a chip in Today's
 * heading ("← Ann", "← All"). A person's week has the family day's text size; everyone's week
 * (up to ~7 items a day, read up close after a tap) stays at 1. Today carries over what is
 * overdue ("from Fri"), as on the family day; yesterday is not shown. */
function renderWeekSplit(d: BoardDay, person: string | null, opts: { refresh?: number; weather?: WeatherNow | null }): string {
  const back = `/board/week${person ? `?person=${encodeURIComponent(person)}` : ''}`;
  const c: Ctx = { d, details: [], back, canCheck: e => e.date === d.today };
  const name = person ? (d.names.get(person.toLowerCase()) ?? person) : 'All';
  const who: WithWho = person ? false : 'always';
  const zoom = person ? scaleOf(d.board) : 1;
  const rowsH = H.screen - 1 - H.pad, head = SPLIT_HEAD, cell = (rowsH - 2 * head) / 2, width = 2200 / 3;
  const days = Array.from({ length: 6 }, (_, i) => shift(d.today, i)).map((date, i) => {
    const c0 = 1 + (i % 3), r = 1 + 2 * Math.floor(i / 3);
    const day = entriesOn(d, date, date === d.today).filter(e => !person || inColumn(person)(e));
    const f = fitBand([...day.filter(e => e.band === 'schedule'), ...day.filter(e => e.band === 'todo')], [], width / zoom, cell / zoom - 1.6, true, true);
    const dow = fromYmd(date).getDay(), we = dow === 0 || dow === 6 ? ' weekend' : '', today = date === d.today ? ' today' : '';
    const w = opts.weather?.days.find(x => x.date === date);
    const wHtml = w ? `<span class="hw">${skyIcon(w.sky)}${w.max}°/${w.min}°</span>` : '';
    return `<div class="colhead wk${today}${we}${r > 1 ? ' lower' : ''}" data-c="${c0}" data-r="${r}">${i === 0 ? `<a class="navchip" href="/board" data-go="/board">← ${esc(name)}</a>` : ''}<span class="dlabel">${esc(wd(date))} <span class="dnum">${fromYmd(date).getDate()}</span></span>${wHtml}</div>
      <div class="cell zoomed${today}${we}${i % 3 === 2 ? ' last' : ''}" data-c="${c0}" data-r="${r + 1}">${bandHtml(c, f, who, true)}</div>`;
  }).join('');
  const body = `<main class="grid split nohead wk" data-go="/board">${days}</main>`;
  const css = gridCss(3, [head, cell, head, cell]) + `.cell.zoomed{zoom:${zoom}}`;
  return page(body, c, css, { refresh: Math.min(300, opts.refresh ?? 300), refreshTo: `${back}${person ? '&' : '?'}auto=1`, idleHome: 180 });
}

/** Night: the date and the first things of the next morning, large; refreshed rarely. A tap
 * anywhere wakes the board (WAKE_MS). */
export function renderNight(d: BoardDay): string {
  const c: Ctx = { d, details: [], back: '/board', canCheck: () => false };
  const date = d.now.slice(11, 16) >= '12:00' ? shift(d.today, 1) : d.today;
  const items = entriesOn(d, date, false).filter(e => !e.continued).slice(0, 8);
  const body = `<a class="night" href="/board" data-go="/board"><div class="ndate">${esc(longDate(d.today))}</div>
    <div class="nlabel">${date === d.today ? 'Today' : 'Tomorrow'}</div>
    ${items.map(e => `<div class="nline">${e.time ? `<span class="ltime">${esc(e.time)}</span>` : ''}${esc(e.name || e.title)}<span class="nwho">${esc(Array.isArray(e.who) ? whoNames(d, e) : '')}</span></div>`).join('') || '<div class="nline">Nothing planned</div>'}
    <span class="nopen" data-go="/board">Tap to show the board</span></a>`;
  return page(body, c, '', { refresh: 1800, refreshTo: '/board?auto=1' });
}

/** The grid of a page: column and row sizes, and where each cell goes (data-c, data-r). */
const gridCss = (cols: number, rows: number[]): string =>
  `.grid{grid-template-columns:repeat(${cols},1fr);grid-template-rows:${rows.map(r => `${r.toFixed(1)}rem`).join(' ')}}`
  + Array.from({ length: cols }, (_, i) => `[data-c="${i + 1}"]{grid-column:${i + 1}}`).join('')
  + rows.map((_, i) => `[data-r="${i + 1}"]{grid-row:${i + 1}}`).join('');

/** Something the board calls out over the whole page (server/board.md, Alerts): huge, with one button that
 * does it (posts `fields` to `action`), and a beep every 2 minutes until then. Messages for now;
 * the shape fits any entry of the day. */
interface Callout { strip: string; title: string; action: string; fields: Record<string, string> }

const calloutsOf = (c: Ctx): Callout[] => c.d.alerts.map(x => ({
  strip: msgStrip(c.d, x.message), title: x.message.title, action: '/board/dismiss',
  fields: { space: x.message.space, id: x.message.id, date: x.date, back: c.back },
}));

/** The title's size by its length: a few words fill the screen, a sentence still fits. */
const calloutSize = (t: string): number => { const n = [...t].length; return n <= 12 ? 20 : n <= 24 ? 15 : n <= 48 ? 11 : 8; };

function calloutHtml(list: Callout[]): string {
  const a = list[0];
  if (!a) return '';
  const hidden = Object.entries(a.fields).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
  return `<div class="callout" id="callout"><div class="cstrip">${esc(a.strip)}</div>
<div class="ctitle" lang="${/[\u0400-\u04FF]/.test(a.title) ? 'ru' : 'en'}" data-size="${calloutSize(a.title)}">${esc(a.title)}</div>
<form method="post" action="${esc(a.action)}">${hidden}<button class="cbtn">Done ✓</button></form>${list.length > 1 ? `<div class="cmore">+${list.length - 1} more after this</div>` : ''}</div>`;
}

function page(body: string, c: Ctx, css: string, opts: { refresh: number; idleHome?: number; refreshTo: string }): string {
  const nonce = crypto.randomBytes(12).toString('base64');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,user-scalable=no">
<noscript><meta http-equiv="refresh" content="${opts.refresh};url=${esc(opts.refreshTo)}"></noscript>
<title>dodo board</title><style nonce="${nonce}">${CSS}${css}</style></head><body>
${body}
${calloutHtml(calloutsOf(c))}
<dialog id="dlg"></dialog>
${c.details.map((h, i) => `<template id="d${i}">${h}</template>`).join('')}
<script nonce="${nonce}">${SCRIPT.replace('IDLE', () => String(opts.idleHome ?? 0)).replace('REFRESH', () => String(opts.refresh))
    .replace('TO', () => JSON.stringify(opts.refreshTo).replace(/</g, '\\u003c'))}</script>
</body></html>`;
}

/** A response header that only a rendered board page carries: what an automatic load checks for. */
export const BOARD_HEADER = 'x-dodo-board';
/** Where a page says its own tag (http/board.ts puts it in when serving). */
export const TAG_MARK = '__DODO_TAG__';

/** The board's service worker (/board/sw.js, scope /board). Every load of a board page passes it:
 * a good answer (200 with BOARD_HEADER) is kept; when the network, the tunnel or the server fails
 * (an error or any other answer but a redirect or 401), the last good page is served instead,
 * marked offline, and its script brings the live board back. Only page loads; posts, probes and
 * the tag go to the network as they are. */
export const BOARD_SW = `const KEEP='dodo-board',LAST='/board/last-good';
self.addEventListener('install',function(){self.skipWaiting();});
self.addEventListener('activate',function(e){e.waitUntil(self.clients.claim());});
self.addEventListener('fetch',function(e){
  var r=e.request;
  if(r.mode!=='navigate'||r.method!=='GET')return;
  e.respondWith(fetch(r).then(function(res){
    if(res.type==='opaqueredirect'||res.status===401||(res.status>=300&&res.status<400))return res;
    if(res.status===200&&res.headers.get('${BOARD_HEADER}')){var c=res.clone();caches.open(KEEP).then(function(k){return k.put(LAST,c);});return res;}
    return kept(res);
  },function(){return kept(null);}));
});
function kept(res){
  return caches.open(KEEP).then(function(k){return k.match(LAST);}).then(function(m){
    if(!m)return res||Response.error();
    var h=new Headers(m.headers);h.delete('content-length');
    return m.text().then(function(html){return new Response(html.replace('<body>','<body class="offline">'),{status:200,headers:h});});
  });
}`;

/** The content security policy of a board page (its style and script carry the nonce). */
export const boardCsp = (html: string): string => {
  const nonce = /nonce="([^"]+)"/.exec(html)?.[1] ?? '';
  return `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; media-src 'self'; worker-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;
};

// Taps: a box or line opens its details (closed after a minute); a name, or anything in its column
// that is not an item, opens that week; on a week, anything that is not an item goes back to the
// family day; anywhere on the night screen wakes the board (data-go: where to). It opens on pointerup, not click: a finger
// that slides a little gets no click from the browser. The name (or the back or wake button)
// turns black at once, as the answer to the tap while the page loads. The first second of a page
// takes no such taps: the second tap of an impatient double tap would undo the first. A person's week goes back to the
// family view after IDLE seconds without a touch; forms post and the server redirects back. Every
// touch (at most every 30 s) tells the server (POST /board/touch), whoever listens there.
// Automatic loads (every REFRESH seconds to TO, and the idle return) first ask the server with a
// HEAD request and go only when it answers as the board (BOARD_HEADER); otherwise the page stays
// as it is, marked offline, and asks again every minute. A load that ends on a network or proxy
// error page would have no script left to bring the board back.
// Loads the page does not start (Fully reloading on a network change, a restart) cannot be probed:
// the service worker (BOARD_SW) answers those with the last good page when the server cannot.
// A callout (an alert on now) beeps on load and every 2 minutes (Fully Kiosk's fully.playSound, else
// an <audio>), each time also reporting a touch so the frontlight comes on.
// Every 30 s the page asks /board/tag what it would look like now and reloads when that differs
// from its own tag (not while a detail is open or just after a touch); the timed load is a fallback.
const SCRIPT = `(function(){
var dlg=document.getElementById('dlg'),timer=null;
function close(){if(dlg.open)dlg.close();clearTimeout(timer);}
document.addEventListener('click',function(ev){
  var t=ev.target;
  if(t.closest('[data-close]')){close();return;}
  if(t.closest('form'))return;
  var m=t.closest('[data-d]');
  if(m){var tpl=document.getElementById('d'+m.getAttribute('data-d'));dlg.innerHTML='';dlg.appendChild(tpl.content.cloneNode(true));dlg.showModal();clearTimeout(timer);timer=setTimeout(close,60000);return;}
  if(t===dlg)close();
});
var down=null,leaving=false,born=Date.now();
function dest(t){return t.closest('[data-d],form')?null:t.closest('[data-go]');}
function open(el){
  if(leaving||Date.now()-born<1000)return;
  leaving=true;
  var u=el.getAttribute('data-go'),h=document.querySelectorAll('.colhead[data-go],.navchip,.backbtn,.nopen');
  for(var i=0;i<h.length;i++)if(h[i].getAttribute('data-go')===u)h[i].classList.add('busy');
  setTimeout(function(){leaving=false;for(var i=0;i<h.length;i++)h[i].classList.remove('busy');},10000); // the load failed
  location.href=u;
}
document.addEventListener('pointerdown',function(ev){down=ev.isPrimary?{el:dest(ev.target),x:ev.clientX,y:ev.clientY}:null;});
document.addEventListener('pointercancel',function(){down=null;});
document.addEventListener('pointerup',function(ev){
  var d=down;down=null;
  if(d&&d.el&&!ev.button&&Math.abs(ev.clientX-d.x)+Math.abs(ev.clientY-d.y)<innerWidth/20)open(d.el);
});
document.addEventListener('click',function(ev){var el=dest(ev.target);if(el){ev.preventDefault();open(el);}});
var idle=IDLE;
var target=null;
function go(u){var first=target===null;target=u;if(first)probe();}
function probe(){
  if(!window.fetch){location.replace(target);return;}
  var ctl=window.AbortController?new AbortController():null,t=setTimeout(function(){if(ctl)ctl.abort();},20000);
  fetch(target,{method:'HEAD',cache:'no-store',credentials:'same-origin',signal:ctl?ctl.signal:null}).then(function(r){
    clearTimeout(t);
    if(r.status===200&&r.headers.get('${BOARD_HEADER}'))location.replace(target);else retry();
  },function(){clearTimeout(t);retry();});
}
function retry(){document.body.classList.add('offline');setTimeout(probe,60000);}
var back=TO;
setTimeout(function(){go(back);},REFRESH*1000);
if(idle){var it=setTimeout(home,idle*1000);document.addEventListener('pointerdown',function(){clearTimeout(it);it=setTimeout(home,idle*1000);});}
function home(){go('/board?auto=1');}
var lit=0;
document.addEventListener('pointerdown',function(){var n=Date.now();if(n-lit<30000||!window.fetch)return;lit=n;fetch('/board/touch',{method:'POST',keepalive:true}).catch(function(){});});
document.addEventListener('submit',function(ev){var b=ev.target.querySelector('button');if(b)b.classList.add('busy');});
if(navigator.serviceWorker)navigator.serviceWorker.register('/board/sw.js',{scope:'/board'}).catch(function(){});
var callout=document.getElementById('callout');
function beep(){
  var u=location.origin+'/board/beep.wav';
  if(window.fully&&fully.playSound)fully.playSound(u,false);
  else{try{var a=new Audio(u);if(a.play)a.play().catch(function(){});}catch(e){}}
  if(window.fetch)fetch('/board/touch',{method:'POST',keepalive:true}).catch(function(){});
}
if(callout){beep();setInterval(beep,120000);}
var mine='${TAG_MARK}',touched=0,kept=document.body.classList.contains('offline'); // served by the worker
document.addEventListener('pointerdown',function(){touched=Date.now();});
setInterval(function(){
  if(!window.fetch||target!==null)return;
  fetch('/board/tag?u='+encodeURIComponent(location.pathname+location.search)+(kept?'&kept=1':''),{cache:'no-store',credentials:'same-origin'}).then(function(r){return r.ok?r.text():'';}).then(function(t){
    if(t){document.body.classList.remove('offline');kept=false;} // a page the worker kept, and the server is back
    if(t&&t!==mine&&!dlg.open&&Date.now()-touched>20000)go(back);
  },function(){});
},30000);
})();`;

const CSS = `
html{font-size:min(calc(100vw / 220),calc(100vh / 165));}
*{box-sizing:border-box;margin:0;padding:0}
body{width:220rem;height:165rem;overflow:hidden;background:#fff;color:#000;font-family:system-ui,-apple-system,Roboto,"Segoe UI",sans-serif;font-weight:600;-webkit-tap-highlight-color:transparent}
a{color:#000;text-decoration:none}
header{height:15rem;display:flex;align-items:center;justify-content:space-between;padding:0 3rem;border-bottom:.5rem solid #000}
.date{font-size:8.8rem;font-weight:900;letter-spacing:-.1rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.weather{text-align:right}
.wnow{font-size:7rem;font-weight:900;line-height:1}
.rain{font-size:5rem}
.wsub{font-size:3rem;margin-top:.6rem}
.grid{display:grid;height:150rem;padding:0 .6rem 2.4rem}
.colhead{display:flex;align-items:center;justify-content:center;font-size:5.4rem;font-weight:900;border-bottom:.3rem solid #000;margin:0 .6rem;white-space:nowrap;overflow:hidden}
.colhead.busy,.navchip.busy,.nopen.busy{background:#000;color:#fff}
[data-go]{cursor:pointer;touch-action:none}
.colhead .dnum{font-weight:600;margin-left:1.2rem}
.colhead.today{background:#000;color:#fff;border-radius:0 0 1.8rem 1.8rem}
.cell{overflow:hidden;padding:1.6rem .6rem 0;border-right:.3rem solid #000}
.cell.last{border-right:none}
.cell.weekend{background:#ececec}
.colhead.weekend:not(.today){background:#ececec}
.cell.weekend-end{border-right-width:1rem}
.cell.msgs{padding-top:1.2rem}
.split .colhead{font-size:8rem}
.split .colhead.lower{border-top:.5rem solid #000;margin-top:-.2rem}
.grid.nohead{height:165rem;padding-top:1rem}
.dayrow{display:flex;gap:1.2rem;height:14.6rem;margin-bottom:1.2rem}
.datebox,.wbox{display:flex;flex-direction:column;justify-content:center;border:.5rem solid #000;border-radius:1.8rem;padding:0 1.6rem;overflow:hidden}
.datebox{flex:1;min-width:0}
.wbox{flex:none;text-align:right}
.dday{font-size:4.8rem;font-weight:900;letter-spacing:-.1rem;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ddate{font-size:4rem;font-weight:800;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wtemp{font-size:5.4rem;font-weight:900;line-height:1.15;white-space:nowrap}
.wtemp .sky{width:5.6rem;height:5.6rem;margin-right:1rem;vertical-align:-1rem}
.hw .sky{width:4.8rem;height:4.8rem;margin-right:.8rem;vertical-align:-.9rem}
.wline{font-size:2.8rem;font-weight:700;line-height:1.25;white-space:nowrap}
.colhead.wk{justify-content:space-between;gap:1.6rem;padding:0 1.2rem;font-size:7rem}
.colhead.wk.today{border-radius:0 0 1.8rem 1.8rem}
.colhead.wk .dlabel{flex:none}
.hw{font-size:4.4rem;font-weight:700;white-space:nowrap}
.navchip{flex:none;font-size:5rem;font-weight:900;background:#fff;color:#000;border-radius:1.6rem;padding:.4rem 2rem}
.navchip.busy{border:.3rem solid #fff}
.cell.zoomed .box.s-std,.cell.zoomed .box.s-big{min-height:7.4rem}
.cell.todo{border-top:.3rem dashed #000}
.coming{border:.3rem solid #000;border-radius:1.8rem;padding:.4rem 1rem .6rem;margin-bottom:1.2rem}
.clabel{font-size:2.6rem;font-weight:900;letter-spacing:.2rem;text-transform:uppercase;line-height:4.4rem}
.coming .line{padding-left:0}
.box{position:relative;display:flex;align-items:stretch;border:.5rem solid #000;border-radius:1.8rem;margin-bottom:1.2rem;background:#fff;overflow:hidden}
.box.s-half{min-height:7.4rem}.box.s-std{min-height:11.6rem}.box.s-big{min-height:17rem}
.band{flex:0 0 2.2rem;border-right:.4rem solid #000}
.k-personal .band{background:#000}
.k-home .band{background:radial-gradient(circle,#000 34%,transparent 36%) 0 0/1.1rem 1.1rem #fff}
.k-school .band{background:repeating-linear-gradient(45deg,#000 0 .6rem,#fff .6rem 1.3rem)}
.main{flex:1;min-width:0;padding:1rem 1.2rem;display:flex;flex-direction:column;justify-content:center;cursor:pointer}
/* The title: up to two lines, the second one smaller (as on the web dashboard); a name: one line. */
.title{font-size:3.4rem;font-weight:800;line-height:4.2rem;max-height:9rem;overflow:hidden;hyphens:auto;overflow-wrap:break-word}
.title::first-line{font-size:4rem;line-height:4.8rem}
.title.named{font-size:4rem;line-height:4.8rem;max-height:4.8rem;white-space:nowrap;text-overflow:ellipsis}
.tline{font-size:3.2rem;font-weight:800;line-height:1.15;margin-top:.4rem;font-variant-numeric:tabular-nums}
.detail{font-size:3rem;font-weight:600;line-height:1.2;margin-top:.4rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.box form{display:flex;align-items:center;padding-right:1.2rem}
.box.must{background:#000;color:#fff}
.box.must .band{border-right-color:#fff}
.box.carried{background:repeating-linear-gradient(135deg,#fff 0 1.2rem,#d0d0d0 1.2rem 1.6rem)}
.box.carried .title .tt{background:#fff;box-decoration-break:clone;-webkit-box-decoration-break:clone;padding:0 .4rem}
.box.carried .detail{background:#fff;align-self:flex-start;padding:0 .4rem}
.box.done{border-style:dashed;color:#7a7a7a;background:#fff}
.box.done .tt{text-decoration:line-through}
.box.done .band{opacity:.4}
.box.msg{border-radius:1.8rem 1.8rem 1.8rem .4rem;border-width:.6rem;background:#e0e0e0}
.box.msg .main{padding:0 0 1.2rem;justify-content:flex-start}
/* a message: a note, not a task: grey paper, a black strip saying from whom to whom, larger text */
.box.msg .mstrip{background:#000;color:#fff;font-size:2.6rem;font-weight:800;line-height:4.2rem;height:4.2rem;padding:0 1.6rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.box.msg .title{font-size:5rem;font-weight:900;line-height:6rem;max-height:12rem;padding:0 1.6rem}.box.msg .title::first-line{font-size:5rem;line-height:6rem}
.box.more-box{justify-content:center;border-style:dotted}
.line{display:flex;gap:1.2rem;align-items:baseline;font-size:3rem;line-height:4.2rem;height:4.2rem;white-space:nowrap;overflow:hidden;cursor:pointer;padding-left:.4rem}
.line .day{font-weight:900;flex:0 0 6rem}
.line .ltime{font-weight:800}
.line .lt{overflow:hidden;text-overflow:ellipsis}
.line .lwho{flex:none;font-size:2.6rem;font-weight:600}
.line.done .lt{text-decoration:line-through;color:#7a7a7a}
.more{font-size:3rem;line-height:4.2rem;font-weight:800;padding-left:.4rem}
.btn{font:inherit;font-size:3.6rem;font-weight:800;border:.5rem solid #000;border-radius:1.6rem;background:#fff;color:#000;padding:1.2rem 3rem;cursor:pointer}
.btn.busy{background:#000;color:#fff}
.backbtn{font-size:4.4rem}
.callout{position:fixed;left:5rem;right:5rem;top:5rem;bottom:5rem;z-index:10;background:#fff;border:1.6rem solid #000;border-radius:4rem;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:5rem;overflow:hidden}
.cstrip{background:#000;color:#fff;font-size:5rem;font-weight:800;line-height:1.3;padding:1rem 4rem;border-radius:1.2rem}
.ctitle[data-size="20"]{font-size:20rem}.ctitle[data-size="15"]{font-size:15rem}.ctitle[data-size="11"]{font-size:11rem}.ctitle[data-size="8"]{font-size:8rem}
.ctitle{font-weight:900;line-height:1.1;margin:5rem 0;overflow-wrap:anywhere;hyphens:auto}
.cbtn{background:#000;color:#fff;border:0;border-radius:3rem;font-size:8rem;font-weight:900;padding:3rem 12rem;cursor:pointer}
.cmore{font-size:4rem;font-weight:700;margin-top:3rem}
dialog{margin:auto;width:110rem;max-height:120rem;border:.6rem solid #000;border-radius:2.4rem;padding:4rem;background:#fff;color:#000}
dialog::backdrop{background:rgba(255,255,255,.6)}
dialog .btn:focus{outline:none}
dialog h2{font-size:6rem;font-weight:900;line-height:1.15}
.dhead{display:flex;align-items:flex-start;gap:3rem;margin-bottom:2.4rem}
.check{flex:none;width:7rem;height:7rem;border-radius:50%;border:.6rem solid #000;background:#fff;cursor:pointer}
.check.on{background:#7a7a7a;border-color:#7a7a7a}
.check.busy{background:#000}
dialog .facts{font-size:4rem;line-height:1.4}
dialog .notes{font-size:3.4rem;line-height:1.4;margin-top:2.4rem;white-space:pre-wrap;border-top:.3rem solid #000;padding-top:2rem}
.dlg-foot{display:flex;gap:3rem;justify-content:flex-end;margin-top:4rem}
.night{position:fixed;top:0;left:0;right:0;bottom:0;overflow:hidden;padding:12rem 14rem;color:#000;text-decoration:none}
.ndate{font-size:12rem;font-weight:900}
.nlabel{font-size:6rem;font-weight:900;margin:8rem 0 3rem;border-bottom:.5rem solid #000;padding-bottom:1.5rem}
.nline{font-size:6rem;line-height:1.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.nline .ltime{display:inline-block;width:20rem;font-weight:900}
.nwho{font-size:4rem;margin-left:3rem}
.nopen{display:inline-block;margin-top:8rem;font-size:4rem;border:.5rem solid #000;border-radius:1.6rem;padding:1.6rem 3rem}
.offline::after{content:"Offline, retrying";position:fixed;left:50%;bottom:0;transform:translateX(-50%);background:#000;color:#fff;font-size:3.6rem;font-weight:900;padding:.8rem 3rem;border-radius:1.6rem 1.6rem 0 0}
`;

