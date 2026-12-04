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
const titleLines = (e: DayEntry, width: number): number => (e.name ? 1 : Math.min(2, Math.ceil((titleOf(e).length + (e.time ? 6 : 0)) / Math.max(6, Math.floor((width - 150) / 22)))));
function boxHeight(e: DayEntry, width: number, compact: boolean, shrunk = false): number {
  const lines = titleLines(e, width);
  const natural = 2.4 + lines * 4.8 + (hasDetail(e) && !shrunk ? 3.6 : 0);
  return Math.max(shrunk ? BOX.half : BOX[sizeOf(e, compact)], natural) + H.gap;
}
const hasDetail = (e: DayEntry): boolean => !!detailOf({ ...e, time: null }, wd) || (Array.isArray(e.who) && e.who.length > 1);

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
function detailText(c: Ctx, e: DayEntry, withWho: boolean): string {
  let detail = detailOf({ ...e, time: null }, wd);
  if (e.aim?.unit === 'count' && e.aim.target <= 7) detail = detail.replace(/^(\d+)\/(\d+) this week/, `${'●'.repeat(Math.min(e.aim.done, e.aim.target))}${'○'.repeat(Math.max(0, e.aim.target - e.aim.done))} $1/$2`);
  const who = withWho && Array.isArray(e.who) && e.who.length > 1 ? whoNames(c.d, e) : '';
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
  c.details.push(`<h2>${esc(e.title)}</h2><p class="facts">${facts.map(esc).join('<br>')}</p>${notes ? `<p class="notes">${esc(notes)}</p>` : ''}
    <div class="dlg-foot">${c.canCheck(e) ? doneForm(c, e, e.done ? 'Undo' : 'Done', 'btn') : ''}<button class="btn" data-close>Close</button></div>`);
  return c.details.length - 1;
}

const doneForm = (c: Ctx, e: DayEntry, label: string, cls: string): string =>
  `<form method="post" action="/board/done"><input type="hidden" name="key" value="${esc(e.key)}"><input type="hidden" name="back" value="${esc(c.back)}"><button class="${cls}" aria-label="${esc(label)}">${cls === 'check' ? '' : esc(label)}</button></form>`;

function box(c: Ctx, e: DayEntry, opts: { shrunk?: boolean; withWho?: boolean; compact?: boolean } = {}): string {
  const must = !e.done && (e.important || dueNow(e));
  const cls = ['box', `k-${kindOf(c.d, e.space)}`, `s-${opts.shrunk ? 'half' : sizeOf(e, !!opts.compact)}`, e.done && 'done', must && 'must', e.from && !e.done && !must && 'carried'].filter(Boolean).join(' ');
  const detail = opts.shrunk ? '' : detailText(c, e, opts.withWho ?? false);
  const i = details(c, e);
  return `<div class="${cls}"><div class="band"></div><div class="main" data-d="${i}">
      <div class="title">${e.time ? `<span class="time">${esc(e.time)}</span>` : ''}<span class="tt">${esc(titleOf(e))}</span></div>
      ${detail ? `<div class="detail">${esc(detail)}</div>` : ''}</div>
    ${c.canCheck(e) ? doneForm(c, e, e.done ? 'Undo' : 'Done', 'check') : ''}</div>`;
}

function listLine(c: Ctx, e: DayEntry, withDay = true): string {
  return `<div class="line${e.done ? ' done' : ''}" data-d="${details(c, e)}">${withDay ? `<span class="day">${esc(wd(e.date))}</span>` : ''}${e.time ? `<span class="ltime">${esc(e.time)}</span>` : ''}<span class="lt">${esc(e.name || e.title)}</span></div>`;
}

function message(c: Ctx, a: AnnouncementOut): string {
  return `<div class="box msg s-half"><div class="main"><div class="title"><span class="tt">${esc(a.text)}</span></div>${a.author ? `<div class="detail">— ${esc(a.author)}</div>` : ''}</div>
    <form method="post" action="/board/dismiss"><input type="hidden" name="space" value="${esc(a.space)}"><input type="hidden" name="index" value="${a.index}"><input type="hidden" name="text" value="${esc(a.text)}"><input type="hidden" name="back" value="${esc(c.back)}"><button class="check" aria-label="No longer relevant"></button></form></div>`;
}

const more = (n: number, what: string): string => (n ? `<div class="more">+${n} ${what}</div>` : '');
const bandHtml = (c: Ctx, f: Fit, withWho: boolean, compact = false, withDay = true): string =>
  f.boxes.map(x => box(c, x.e, { shrunk: x.shrunk, withWho, compact })).join('') + (f.moreBoxes ? `<div class="box more-box s-half"><div class="main"><div class="title"><span class="tt">+${f.moreBoxes} more</span></div></div></div>` : '')
  + f.lines.map(e => listLine(c, e, withDay)).join('') + more(f.moreLines, 'more');

function weatherHtml(w: WeatherNow | null): string {
  if (!w) return '';
  return `<div class="weather"><div class="wnow">${w.temp}°${w.rainFrom ? ` <span class="rain">☂ ${esc(w.rainFrom)}</span>` : ''}</div><div class="wsub">max ${w.max}° · min ${w.min}° · ${esc(w.updated)}</div></div>`;
}

/** The family day: All and a column per member, each with messages, Schedule and To do. */
export function renderFamily(d: BoardDay, weather: WeatherNow | null, opts: { backToNight?: boolean } = {}): string {
  const c: Ctx = { d, details: [], back: '/board', canCheck: e => e.date === d.today };
  const t0 = d.today;
  const today = entriesOn(d, t0, true);
  const later = Array.from({ length: 6 }, (_, i) => shift(t0, i + 1)).flatMap(date => entriesOn(d, date, false)).filter(e => !e.continued);
  const width = 2200 / d.columns.length;

  const cols = d.columns.map(col => {
    const mine = today.filter(inColumn(col.email));
    // carried over: at most 3 per person, the latest first
    const carried = mine.filter(e => e.from && e.date === t0 && !e.done && e.from < t0).sort((a, b) => b.from!.localeCompare(a.from!)).slice(3);
    const shown = mine.filter(e => !carried.includes(e));
    const msgs = d.announcements.filter(a => (col.email ? a.for.some(f => f.toLowerCase() === col.email!.toLowerCase()) : !a.for.length));
    const next = later.filter(inColumn(col.email));
    return {
      col, msgs: msgs.slice(0, 2), moreMsgs: Math.max(0, msgs.length - 2),
      schedule: { boxes: shown.filter(e => e.band === 'schedule'), lines: next.filter(e => e.band === 'schedule') },
      todo: { boxes: shown.filter(e => e.band === 'todo'), lines: next.filter(e => e.band === 'todo' && e.date <= sundayOf(t0)) },
    };
  });

  // Row heights: messages as tall as the most of any column; the rest split between the bands.
  const msgH = Math.max(0, ...cols.map(x => (x.msgs.length ? 1.2 : 0) + x.msgs.length * (H.msg + H.gap) + (x.moreMsgs ? H.line : 0)));
  const avail = H.screen - H.header - H.head - H.pad - msgH;
  const natural = (band: 'schedule' | 'todo') => Math.max(0, ...cols.map(x => fitBand(x[band].boxes, x[band].lines, width, Infinity).height));
  const sN = natural('schedule'), tN = natural('todo');
  const sH = sN + tN <= avail ? sN : Math.min(sN, Math.max(avail * 0.5, avail - tN));
  const tH = avail - sH;

  const grid = cols.map((x, i) => {
    const s = fitBand(x.schedule.boxes, x.schedule.lines, width, sH), t = fitBand(x.todo.boxes, x.todo.lines, width, tH);
    const last = i === cols.length - 1 ? ' last' : '';
    const pos = (row: number) => `data-c="${i + 1}" data-r="${row}"`;
    const headLink = `/board/week${x.col.email ? `?person=${encodeURIComponent(x.col.email)}` : ''}`;
    return `<a class="colhead" href="${esc(headLink)}" ${pos(1)}>${esc(x.col.name)}</a>
      <div class="cell msgs${last}" ${pos(2)}>${x.msgs.map(a => message(c, a)).join('')}${more(x.moreMsgs, 'messages')}</div>
      <div class="cell sched${last}" ${pos(3)}>${bandHtml(c, s, !x.col.email)}</div>
      <div class="cell todo${last}" ${pos(4)}>${bandHtml(c, t, !x.col.email)}</div>`;
  }).join('');

  const body = `<header><div class="date">${esc(longDate(t0))}</div>${weatherHtml(weather)}</header>
    <main class="grid">${grid}</main>`;
  return page(body, c, gridCss(d.columns.length, [H.head, msgH, sH, tH]), opts.backToNight ? { refresh: 180, refreshTo: '/board' } : { refresh: 300 });
}

/** A person's week (or everyone's): yesterday, today and the next 5 days. Back to the family view
 * after 3 minutes without a touch. */
export function renderWeek(d: BoardDay, person: string | null): string {
  const back = `/board/week${person ? `?person=${encodeURIComponent(person)}` : ''}`;
  const c: Ctx = { d, details: [], back, canCheck: e => e.date === d.today };
  const days = Array.from({ length: 7 }, (_, i) => shift(d.today, i - 1));
  const name = person ? d.names.get(person.toLowerCase()) ?? person : 'Everyone';
  const width = 2200 / 7, avail = H.screen - H.header - H.head - H.pad;
  const cols = days.map((date, i) => {
    const day = entriesOn(d, date, false).filter(e => !person || inColumn(person)(e));
    const f = fitBand(day.filter(e => e.band === 'schedule'), [], width, avail * 0.62, true);
    const todo = day.filter(e => e.band === 'todo');
    const room = Math.max(0, Math.floor((avail - f.height - H.band) / H.line));
    const shownLines = todo.length > room ? todo.slice(0, Math.max(0, room - 1)) : todo;
    const t: Fit = { boxes: [], lines: shownLines, moreBoxes: 0, moreLines: todo.length - shownLines.length, height: 0 };
    return `<div class="colhead${date === d.today ? ' today' : ''}" data-c="${i + 1}" data-r="1">${esc(date === d.today ? 'Today' : wd(date))} <span class="dnum">${fromYmd(date).getDate()}</span></div>
      <div class="cell${date === d.today ? ' today' : ''}${i === 6 ? ' last' : ''}" data-c="${i + 1}" data-r="2">${bandHtml(c, f, !person, true)}${bandHtml(c, t, !person, true, false)}</div>`;
  }).join('');
  const body = `<header><div class="date">${esc(name)}${person ? '’s week' : ': the week'}</div><a class="btn backbtn" href="/board">← All</a></header>
    <main class="grid week">${cols}</main>`;
  return page(body, c, gridCss(7, [H.head, avail]), { refresh: 300, idleHome: 180 });
}

/** Night: the date and the first things of the next morning, large; refreshed rarely. */
export function renderNight(d: BoardDay): string {
  const c: Ctx = { d, details: [], back: '/board', canCheck: () => false };
  const date = d.now.slice(11, 16) >= '12:00' ? shift(d.today, 1) : d.today;
  const items = entriesOn(d, date, false).filter(e => !e.continued).slice(0, 8);
  const body = `<div class="night"><div class="ndate">${esc(longDate(d.today))}</div>
    <div class="nlabel">${date === d.today ? 'Today' : 'Tomorrow'}</div>
    ${items.map(e => `<div class="nline">${e.time ? `<span class="ltime">${esc(e.time)}</span>` : ''}${esc(e.name || e.title)}<span class="nwho">${esc(Array.isArray(e.who) ? whoNames(d, e) : '')}</span></div>`).join('') || '<div class="nline">Nothing planned</div>'}
    <a class="nopen" href="/board?day=1">Show the board</a></div>`;
  return page(body, c, '', { refresh: 1800 });
}

/** The grid of a page: column and row sizes, and where each cell goes (data-c, data-r). */
const gridCss = (cols: number, rows: number[]): string =>
  `.grid{grid-template-columns:repeat(${cols},1fr);grid-template-rows:${rows.map(r => `${r.toFixed(1)}rem`).join(' ')}}`
  + Array.from({ length: cols }, (_, i) => `[data-c="${i + 1}"]{grid-column:${i + 1}}`).join('')
  + rows.map((_, i) => `[data-r="${i + 1}"]{grid-row:${i + 1}}`).join('');

function page(body: string, c: Ctx, css: string, opts: { refresh: number; idleHome?: number; refreshTo?: string }): string {
  const nonce = crypto.randomBytes(12).toString('base64');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,user-scalable=no">
<meta http-equiv="refresh" content="${opts.refresh}${opts.refreshTo ? `;url=${esc(opts.refreshTo)}` : ''}">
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
function go(){location.href='/board';}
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
.cell.msgs{padding-top:1.2rem}
.cell.todo{border-top:.3rem dashed #000}
.box{position:relative;display:flex;align-items:stretch;border:.5rem solid #000;border-radius:1.8rem;margin-bottom:1.2rem;background:#fff;overflow:hidden}
.box.s-half{min-height:7.4rem}.box.s-std{min-height:11.6rem}.box.s-big{min-height:17rem}
.band{flex:0 0 2.2rem;border-right:.4rem solid #000}
.k-personal .band{background:#000}
.k-home .band{background:radial-gradient(circle,#000 34%,transparent 36%) 0 0/1.1rem 1.1rem #fff}
.k-school .band{background:repeating-linear-gradient(45deg,#000 0 .6rem,#fff .6rem 1.3rem)}
.main{flex:1;min-width:0;padding:1rem 1.2rem;display:flex;flex-direction:column;justify-content:center;cursor:pointer}
.title{font-size:4rem;font-weight:800;line-height:1.2;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word}
.time{display:inline-block;border:.35rem solid #000;border-radius:.9rem;padding:0 .8rem;margin-right:1rem;font-size:3.4rem;font-weight:900;line-height:1.25;vertical-align:.25rem}
.detail{font-size:3rem;font-weight:600;line-height:1.2;margin-top:.4rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.box form{display:flex;align-items:center;padding-right:1.2rem}
.check{width:6rem;height:6rem;border-radius:50%;border:.5rem solid #000;background:#fff;cursor:pointer}
.check.busy{background:#000}
.box.must{background:#000;color:#fff}
.box.must .band{border-right-color:#fff}
.box.must .time{border-color:#fff}
.box.must .check{border-color:#fff;background:#000}
.box.carried{background:repeating-linear-gradient(135deg,#fff 0 1.2rem,#d0d0d0 1.2rem 1.6rem)}
.box.carried .title .tt{background:#fff;box-decoration-break:clone;-webkit-box-decoration-break:clone;padding:0 .4rem}
.box.carried .detail{background:#fff;align-self:flex-start;padding:0 .4rem}
.box.done{border-style:dashed;color:#7a7a7a;background:#fff}
.box.done .tt{text-decoration:line-through}
.box.done .check{background:#7a7a7a;border-color:#7a7a7a}
.box.done .band{opacity:.4}
.box.msg{border-radius:1.8rem 1.8rem 1.8rem .4rem;border-width:.4rem}
.box.msg .title{font-size:3.6rem;font-weight:700}
.box.more-box{justify-content:center;border-style:dotted}
.line{display:flex;gap:1.2rem;align-items:baseline;font-size:3rem;line-height:4.2rem;height:4.2rem;white-space:nowrap;overflow:hidden;cursor:pointer;padding-left:.4rem}
.line .day{font-weight:900;flex:0 0 6rem}
.line .ltime{font-weight:800}
.line .lt{overflow:hidden;text-overflow:ellipsis}
.line.done .lt{text-decoration:line-through;color:#7a7a7a}
.more{font-size:3rem;line-height:4.2rem;font-weight:800;padding-left:.4rem}
.btn{font:inherit;font-size:3.6rem;font-weight:800;border:.5rem solid #000;border-radius:1.6rem;background:#fff;color:#000;padding:1.2rem 3rem;cursor:pointer}
.backbtn{font-size:4.4rem}
dialog{margin:auto;width:110rem;max-height:120rem;border:.6rem solid #000;border-radius:2.4rem;padding:4rem;background:#fff;color:#000}
dialog::backdrop{background:rgba(255,255,255,.6)}
dialog h2{font-size:6rem;font-weight:900;line-height:1.15;margin-bottom:2.4rem}
dialog .facts{font-size:4rem;line-height:1.4}
dialog .notes{font-size:3.4rem;line-height:1.4;margin-top:2.4rem;white-space:pre-wrap;border-top:.3rem solid #000;padding-top:2rem}
.dlg-foot{display:flex;gap:3rem;justify-content:flex-end;margin-top:4rem}
.night{padding:12rem 14rem}
.ndate{font-size:12rem;font-weight:900}
.nlabel{font-size:6rem;font-weight:900;margin:8rem 0 3rem;border-bottom:.5rem solid #000;padding-bottom:1.5rem}
.nline{font-size:6rem;line-height:1.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.nline .ltime{display:inline-block;width:20rem;font-weight:900}
.nwho{font-size:4rem;margin-left:3rem}
.nopen{display:inline-block;margin-top:8rem;font-size:4rem;border:.5rem solid #000;border-radius:1.6rem;padding:1.6rem 3rem}
`;
