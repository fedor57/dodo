// The wall board (docs/board.md, docs/dashboard.md §5.2-§5.4): server-rendered HTML for an E Ink
// screen of 2200 x 1650, in black and white. One page per state: the family day (All + a column per
// member), a person's week, and the night screen. Days come from shared/day.ts, like the web
// dashboards; this file decides what fits and draws it. Sizes are design pixels: 1rem = 10 px of
// the 2200 x 1650 design, scaled to the real screen.
import crypto from 'node:crypto';
import { localStamp } from './format.ts';
import { stateOf } from './api/shape.ts';
import { assembleDay, boardWho, detailOf, dueNow, forAll, type DayEntry, type DaySpace } from '../shared/day.ts';
import { addDays, fromYmd, ymd, WD_SHORT, WD_LONG, MON_SHORT } from '../shared/dates.ts';
import type { WeatherNow } from './weather.ts';
import type { Space } from './store.ts';
import type { App, BoardConfig, BoardKind } from './types.ts';
import type { AnnouncementOut } from '../shared/types.ts';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const shift = (d: string, n: number): string => ymd(addDays(fromYmd(d), n));
const wd = (d: string): string => WD_SHORT[fromYmd(d).getDay()]!;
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
  announcements: AnnouncementOut[];
  names: Map<string, string>;
}

/** The Spaces of a board: its family Space, then those with `board: <it>`. */
export const boardSpaces = (app: App, b: BoardConfig): Space[] => {
  const home = app.spaces.find(s => s.id === b.space);
  return home ? [home, ...app.spaces.filter(s => s !== home && s.data.space.board === home.id)] : [];
};

export function boardDay(app: App, b: BoardConfig): BoardDay | null {
  const [home, ...rest] = boardSpaces(app, b);
  if (!home) return null;
  const states = [home, ...rest].map(s => stateOf(s, 'viewer'));
  const spaces: DaySpace[] = states.map(s => ({ id: s.id, timezone: s.timezone, members: s.members, slots: s.slots, slotsWeekend: s.slotsWeekend, tasks: s.tasks, plans: s.plans, events: s.events }));
  const now = localStamp(home.data.space.timezone);
  const names = new Map<string, string>();
  for (const s of [...states].reverse()) for (const m of s.members) names.set(m.email.toLowerCase(), m.name);
  return {
    board: b, home, spaces, today: now.slice(0, 10), now,
    columns: [{ email: null, name: 'All' }, ...home.data.space.members.map(m => ({ email: m.email, name: m.name }))],
    announcements: states[0]!.announcements, names,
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

const H = { screen: 165, header: 15, head: 7, pad: 2.4, gap: 1.2, line: 4.2, band: 1.6, msg: 10.4 };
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
function boxHeight(e: DayEntry, width: number, compact: boolean, shrunk = false): number {
  const lines = titleLines(e, width);
  const natural = 2.4 + (lines > 1 ? 9 : 4.8) + (shrunk ? 0 : (e.time ? 3.6 : 0) + (hasRest(e, compact) ? 3.6 : 0));
  return Math.max(shrunk ? BOX.half : BOX[sizeOf(e, compact)], natural) + H.gap;
}
/** A box's own line for the time ("17:00–18:00"), and the rest of its detail line. */
function timeAndRest(e: DayEntry): { time: string; rest: string } {
  const d = detailOf({ ...e, time: null }, wd);
  const till = e.time ? /^till ([^·]*?)(?: · |$)/.exec(d) : null;
  return { time: e.time ? (till ? `${e.time}–${till[1]}` : e.time) : '', rest: till ? d.slice(till[0].length) : d };
}
/** Has a box a detail line under its time? (compact: the week, where everyone's names show) */
const hasRest = (e: DayEntry, compact: boolean): boolean => !!timeAndRest(e).rest || (Array.isArray(e.who) && e.who.length > (compact ? 0 : 1));

/** What of a band is shown in a column: boxes (some shrunk), list lines, and what is left out. */
interface Fit { boxes: { e: DayEntry; shrunk: boolean }[]; lines: DayEntry[]; moreBoxes: number; moreLines: number; height: number }

/** Cut a band to a height (dashboard.md §5.4): list lines beyond 4 → "+N"; done boxes shrink to
 * half; then list lines go; then the last boxes, behind "+N more". */
function fitBand(boxes: DayEntry[], lines: DayEntry[], width: number, max: number, compact = false): Fit {
  const f: Fit = { boxes: boxes.map(e => ({ e, shrunk: false })), lines: lines.slice(0, 4), moreBoxes: 0, moreLines: Math.max(0, lines.length - 4), height: 0 };
  const height = (): number => {
    const b = f.boxes.reduce((n, x) => n + boxHeight(x.e, width, compact, x.shrunk), 0);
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
  let detail = timeAndRest(e).rest;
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
    detailOf({ ...e, time: null }, wd), ev?.location, e.note,
    t?.source?.type === 'link' ? 'From a link' : t?.source?.type, ev && 'From the calendar',
  ].filter(Boolean);
  // Done / undo: a circle before the title, far from Close
  c.details.push(`<div class="dhead">${c.canCheck(e) ? doneForm(c, e, e.done ? 'Undo' : 'Done', `check${e.done ? ' on' : ''}`) : ''}<h2>${esc(e.title)}</h2></div><p class="facts">${facts.map(esc).join('<br>')}</p>${notes ? `<p class="notes">${esc(notes)}</p>` : ''}
    <div class="dlg-foot"><button class="btn" data-close autofocus>Close</button></div>`);
  return c.details.length - 1;
}

const doneForm = (c: Ctx, e: DayEntry, label: string, cls: string): string =>
  `<form method="post" action="/board/done"><input type="hidden" name="key" value="${esc(e.key)}"><input type="hidden" name="back" value="${esc(c.back)}"><button class="${cls}" aria-label="${esc(label)}">${cls.startsWith('check') ? '' : esc(label)}</button></form>`;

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

function message(c: Ctx, a: AnnouncementOut): string {
  c.details.push(`<div class="dhead"><form method="post" action="/board/dismiss"><input type="hidden" name="space" value="${esc(a.space)}"><input type="hidden" name="index" value="${a.index}"><input type="hidden" name="text" value="${esc(a.text)}"><input type="hidden" name="back" value="${esc(c.back)}"><button class="check" aria-label="No longer relevant"></button></form><h2>${esc(a.text)}</h2></div>${a.author ? `<p class="facts">— ${esc(a.author)}</p>` : ''}
    <div class="dlg-foot"><button class="btn" data-close autofocus>Close</button></div>`);
  return `<div class="box msg s-half"><div class="main" data-d="${c.details.length - 1}"><div class="title"><span class="tt">${esc(a.text)}</span></div>${a.author ? `<div class="detail">— ${esc(a.author)}</div>` : ''}</div></div>`;
}

const more = (n: number, what: string): string => (n ? `<div class="more">+${n} ${what}</div>` : '');
const bandHtml = (c: Ctx, f: Fit, withWho: WithWho, compact = false, withDay = true): string =>
  f.boxes.map(x => box(c, x.e, { shrunk: x.shrunk, withWho, compact })).join('') + (f.moreBoxes ? `<div class="box more-box s-half"><div class="main"><div class="title"><span class="tt">+${f.moreBoxes} more</span></div></div></div>` : '')
  + f.lines.map(e => listLine(c, e, { day: withDay, who: withWho })).join('') + more(f.moreLines, 'more');

function weatherHtml(w: WeatherNow | null): string {
  if (!w) return '';
  return `<div class="weather"><div class="wnow">${w.temp}°${w.rainFrom ? ` <span class="rain">☂ ${esc(w.rainFrom)}</span>` : ''}</div><div class="wsub">max ${w.max}° · min ${w.min}° · ${esc(w.updated)}</div></div>`;
}

/** What of a family column is shown (dashboard.md §5.2, like the web Board): messages, today's
 * Schedule boxes, today's To do boxes, then Tomorrow (lines with times) and Coming up (the days
 * after, lines with the weekday, no times), cut to the height. */
interface Lines { lines: DayEntry[]; more: number }
interface Flow { msgs: AnnouncementOut[]; moreMsgs: number; boxes: { e: DayEntry; shrunk: boolean }[]; moreBoxes: number; tomorrow: Lines; coming: Lines }

const LIST = { head: 4.4, pad: 1.6 }; // a Tomorrow / Coming up box: its label, and its border and padding
const listsHeight = (l: Lines): number => (l.lines.length ? LIST.head + LIST.pad + (l.lines.length + (l.more ? 1 : 0)) * H.line + H.gap : 0);
const take = (lines: DayEntry[], n: number): Lines => ({ lines: lines.slice(0, n), more: Math.max(0, lines.length - n) });

function fitFlow(msgs: AnnouncementOut[], boxes: DayEntry[], tomorrow: DayEntry[], coming: DayEntry[], width: number, max: number): Flow {
  const f: Flow = { msgs: msgs.slice(0, 2), moreMsgs: Math.max(0, msgs.length - 2), boxes: boxes.map(e => ({ e, shrunk: false })), moreBoxes: 0, tomorrow: take(tomorrow, 6), coming: take(coming, 8) };
  const height = (): number =>
    f.msgs.length * (H.msg + H.gap) + (f.moreMsgs ? H.line : 0)
    + f.boxes.reduce((n, x) => n + boxHeight(x.e, width, false, x.shrunk), 0) + (f.moreBoxes ? BOX.half + H.gap : 0)
    + listsHeight(f.tomorrow) + listsHeight(f.coming);
  const cut = (l: Lines, keep: number): void => { while (height() > max && l.lines.length > keep) { l.lines.pop(); l.more++; } if (!l.lines.length) l.more = 0; };
  max -= 0.8; // slack for rounding on the device
  if (height() > max) for (const x of f.boxes) if (x.e.done) x.shrunk = true;
  cut(f.coming, 2);
  cut(f.tomorrow, 2);
  while (height() > max && f.boxes.length) { f.boxes.pop(); f.moreBoxes++; }
  cut(f.coming, 0);
  cut(f.tomorrow, 0);
  return f;
}

function listBox(c: Ctx, label: string, l: Lines, o: { day: boolean; time: boolean; who: WithWho }): string {
  if (!l.lines.length) return '';
  return `<div class="coming"><div class="clabel">${esc(label)}</div>${l.lines.map(e => listLine(c, e, o)).join('')}${more(l.more, 'more')}</div>`;
}

/** The family day: All and a column per member, each one flow (as the web Board). */
export function renderFamily(d: BoardDay, weather: WeatherNow | null, opts: { refresh?: number } = {}): string {
  const c: Ctx = { d, details: [], back: '/board', canCheck: e => e.date === d.today };
  const t0 = d.today;
  const today = entriesOn(d, t0, true);
  const later = Array.from({ length: 6 }, (_, i) => shift(t0, i + 1)).flatMap(date => entriesOn(d, date, false))
    .filter(e => !e.continued && (e.band === 'schedule' || e.date <= sundayOf(t0)));
  const width = 2200 / d.columns.length;
  const avail = H.screen - H.header - H.head - H.pad - 1.6;

  const grid = d.columns.map((col, i) => {
    const mine = today.filter(inColumn(col.email));
    // carried over: at most 3 per person, the latest first; the rest are left out
    const tooMany = mine.filter(e => e.from && e.date === t0 && !e.done && e.from < t0).sort((a, b) => b.from!.localeCompare(a.from!)).slice(3);
    const shown = mine.filter(e => !tooMany.includes(e));
    const msgs = d.announcements.filter(a => (col.email ? a.for.some(f => f.toLowerCase() === col.email!.toLowerCase()) : !a.for.length));
    const next = later.filter(inColumn(col.email)), t1 = shift(t0, 1);
    const f = fitFlow(msgs, [...shown.filter(e => e.band === 'schedule'), ...shown.filter(e => e.band === 'todo')], next.filter(e => e.date === t1), next.filter(e => e.date > t1), width, avail);
    const last = i === d.columns.length - 1 ? ' last' : '';
    const headLink = `/board/week${col.email ? `?person=${encodeURIComponent(col.email)}` : ''}`;
    return `<a class="colhead" href="${esc(headLink)}" data-c="${i + 1}" data-r="1">${esc(col.name)}</a>
      <div class="cell flow${last}" data-c="${i + 1}" data-r="2">${f.msgs.map(a => message(c, a)).join('')}${more(f.moreMsgs, 'messages')}`
      + f.boxes.map(x => box(c, x.e, { shrunk: x.shrunk, withWho: !col.email })).join('')
      + (f.moreBoxes ? `<div class="box more-box s-half"><div class="main"><div class="title"><span class="tt">+${f.moreBoxes} more</span></div></div></div>` : '')
      + listBox(c, 'Tomorrow', f.tomorrow, { day: false, time: true, who: !col.email }) + listBox(c, 'Coming up', f.coming, { day: true, time: false, who: !col.email }) + '</div>';
  }).join('');

  const body = `<header><div class="date">${esc(longDate(t0))}</div>${weatherHtml(weather)}</header>
    <main class="grid">${grid}</main>`;
  return page(body, c, gridCss(d.columns.length, [H.head, avail + 1.6]), { refresh: opts.refresh ?? 300, refreshTo: '/board?auto=1' });
}

/** A person's week (or everyone's): yesterday, today and the next 5 days. Back to the family view
 * after 3 minutes without a touch. */
export function renderWeek(d: BoardDay, person: string | null, opts: { refresh?: number } = {}): string {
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
  const body = `<header><div class="date">${esc(title)}</div><a class="btn backbtn" href="/board">← All</a></header>
    <main class="grid week">${cols}</main>`;
  return page(body, c, gridCss(7, [H.head, avail]), { refresh: Math.min(300, opts.refresh ?? 300), refreshTo: `${back}${person ? '&' : '?'}auto=1`, idleHome: 180 });
}

/** Night: the date and the first things of the next morning, large; refreshed rarely. A tap
 * anywhere wakes the board (WAKE_MS). */
export function renderNight(d: BoardDay): string {
  const c: Ctx = { d, details: [], back: '/board', canCheck: () => false };
  const date = d.now.slice(11, 16) >= '12:00' ? shift(d.today, 1) : d.today;
  const items = entriesOn(d, date, false).filter(e => !e.continued).slice(0, 8);
  const body = `<a class="night" href="/board"><div class="ndate">${esc(longDate(d.today))}</div>
    <div class="nlabel">${date === d.today ? 'Today' : 'Tomorrow'}</div>
    ${items.map(e => `<div class="nline">${e.time ? `<span class="ltime">${esc(e.time)}</span>` : ''}${esc(e.name || e.title)}<span class="nwho">${esc(Array.isArray(e.who) ? whoNames(d, e) : '')}</span></div>`).join('') || '<div class="nline">Nothing planned</div>'}
    <span class="nopen">Tap to show the board</span></a>`;
  return page(body, c, '', { refresh: 1800, refreshTo: '/board?auto=1' });
}

/** The grid of a page: column and row sizes, and where each cell goes (data-c, data-r). */
const gridCss = (cols: number, rows: number[]): string =>
  `.grid{grid-template-columns:repeat(${cols},1fr);grid-template-rows:${rows.map(r => `${r.toFixed(1)}rem`).join(' ')}}`
  + Array.from({ length: cols }, (_, i) => `[data-c="${i + 1}"]{grid-column:${i + 1}}`).join('')
  + rows.map((_, i) => `[data-r="${i + 1}"]{grid-row:${i + 1}}`).join('');

function page(body: string, c: Ctx, css: string, opts: { refresh: number; idleHome?: number; refreshTo: string }): string {
  const nonce = crypto.randomBytes(12).toString('base64');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,user-scalable=no">
<meta http-equiv="refresh" content="${opts.refresh};url=${esc(opts.refreshTo)}">
<title>dodo board</title><style nonce="${nonce}">${CSS}${css}</style></head><body>
${body}
<dialog id="dlg"></dialog>
${c.details.map((h, i) => `<template id="d${i}">${h}</template>`).join('')}
<script nonce="${nonce}">${SCRIPT.replace('IDLE', String(opts.idleHome ?? 0))}</script>
</body></html>`;
}

/** The content security policy of a board page (its style and script carry the nonce). */
export const boardCsp = (html: string): string => {
  const nonce = /nonce="([^"]+)"/.exec(html)?.[1] ?? '';
  return `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;
};

// Taps: a box or line opens its details (closed after a minute); a person's week goes back to the
// family view after IDLE seconds without a touch; forms post and the server redirects back.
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
var idle=IDLE;
if(idle){var it=setTimeout(go,idle*1000);document.addEventListener('pointerdown',function(){clearTimeout(it);it=setTimeout(go,idle*1000);});}
function go(){location.href='/board?auto=1';}
document.addEventListener('submit',function(ev){var b=ev.target.querySelector('button');if(b)b.classList.add('busy');});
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
.colhead .dnum{font-weight:600;margin-left:1.2rem}
.colhead.today{background:#000;color:#fff;border-radius:0 0 1.8rem 1.8rem}
.cell{overflow:hidden;padding:1.6rem .6rem 0;border-right:.3rem solid #000}
.cell.last{border-right:none}
.cell.weekend{background:#ececec}
.colhead.weekend:not(.today){background:#ececec}
.cell.weekend-end{border-right-width:1rem}
.cell.msgs{padding-top:1.2rem}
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
.box.msg{border-radius:1.8rem 1.8rem 1.8rem .4rem;border-width:.4rem}
.box.msg .title{font-size:3.2rem;font-weight:700}.box.msg .title::first-line{font-size:3.6rem}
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
.night{display:block;min-height:100vh;padding:12rem 14rem;color:#000;text-decoration:none}
.ndate{font-size:12rem;font-weight:900}
.nlabel{font-size:6rem;font-weight:900;margin:8rem 0 3rem;border-bottom:.5rem solid #000;padding-bottom:1.5rem}
.nline{font-size:6rem;line-height:1.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.nline .ltime{display:inline-block;width:20rem;font-weight:900}
.nwho{font-size:4rem;margin-left:3rem}
.nopen{display:inline-block;margin-top:8rem;font-size:4rem;border:.5rem solid #000;border-radius:1.6rem;padding:1.6rem 3rem}
`;
