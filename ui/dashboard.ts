// Dashboards (docs/product.md §7): the personal dashboard (Today), the family dashboard (a shared
// Space's Overview), the person week, and the Overdue screen. Days are assembled by shared/day.ts;
// this file lays them out with the building blocks: box, list line, message box.
import { S, tkey, taskByKey, spaceOf, projectOf, writable, todayStr, memberName, openTasks, concerns, enc } from './core.ts';
import { api, mutate } from './api.ts';
import { dayLabel } from './goal-marks.ts';
import { esc, mdInline, colorOf, doneMark } from './markup.ts';
import { icon } from './icons.ts';
import { el, menu, openLayer, toast } from './pickers.ts';
import { completeTask, reopenTask } from './actions.ts';
import { openDetail } from './detail.ts';
import { setAddress, dropAddress, itemHref } from './address.ts';
import { goalsField, goalsFieldOf, goalSpacesOf } from './goal-edit.ts';
import { taskRow, group } from './views.ts';
import { assembleDay, boardWho, concernsMember, forAll, detailOf, dueNow, type DaySpace, type DayEntry } from '../shared/day.ts';
import { addDays, fromYmd, ymd, WD_SHORT, WD_LONG, MON_SHORT } from '../shared/dates.ts';
import { effectivePriority } from '../shared/model.ts';
import { alertText, currentMessages, messageFor, parseAlert, parseShow, type Showing } from '../shared/messages.ts';
import { ALL_BOARD, boardKey, boardSpaceIds, boardsFor, findBoard, primarySpace, shownElsewhere } from '../shared/boards.ts';
import { layoutToday, partOf, partsOf, startOf, type DayPart } from '../shared/today.ts';
import type { BoardDef, BoardMessage, CalEvent, Task } from '../shared/types.ts';
import type { SpaceMeta } from './core.ts';

// ---------- data ----------
const daySpaces = (ids?: string[]): DaySpace[] => S.spaces.filter(s => !ids || ids.includes(s.id)).map(s => ({
  id: s.id, timezone: s.timezone, members: s.members, slots: s.slots, slotsWeekend: s.slotsWeekend,
  tasks: S.tasks.filter(t => t.space === s.id), plans: s.plans, events: s.events,
}));
const shift = (d: string, n: number) => ymd(addDays(fromYmd(d), n));
const wd = (d: string) => WD_SHORT[fromYmd(d).getDay()]!;
const dayName = (d: string) => (d === todayStr() ? 'Today' : d === shift(todayStr(), 1) ? 'Tomorrow' : d === shift(todayStr(), -1) ? 'Yesterday' : WD_LONG[fromYmd(d).getDay()]!);
const shortDay = (d: string) => (d === todayStr() ? 'today' : d === shift(todayStr(), -1) ? 'yesterday' : daysAway(d) < 7 && daysAway(d) > 0 ? wd(d) : `${fromYmd(d).getDate()} ${MON_SHORT[fromYmd(d).getMonth()]}`);
const daysAway = (d: string) => Math.round((fromYmd(d).getTime() - fromYmd(todayStr()).getTime()) / 864e5);

// Entries on screen by their element key, for the click handlers.
const shown = new Map<string, DayEntry>();
const entryKey = (e: DayEntry) => `${e.date}|${e.key}`;

// ---------- building blocks ----------
function sizeOf(e: DayEntry): 'half' | 'std' | 'big' {
  if (e.effort !== null && e.effort <= 20) return 'half';
  if (e.effort !== null && e.effort > 60) return 'big';
  return 'std';
}
const bandColor = (e: DayEntry): string => (e.event ? 'var(--d-week)' : colorOf((e.task && projectOf(e.space, e.task.projectId)?.color) || spaceOf(e.space)?.color));
/** Who an entry is for, when several people (always: also one person). */
const whoLabel = (e: DayEntry, always = false): string => (Array.isArray(e.who) && e.who.length > (always ? 0 : 1) ? e.who.map(w => memberName(e.space, w)).join(', ') : '');
const lockMark = (e: DayEntry): string => ((spaceOf(e.space)?.members.length ?? 0) === 1 && S.spaces.some(s => s.members.length > 1) ? `<span class="lock" title="Only you see this">${icon.lock(11)}</span>` : '');

/** What a box shows as its title: the name, else the title without a trailing "(...)" when long. */
function boxTitle(e: DayEntry): { text: string; named: boolean } {
  if (e.name) return { text: e.name, named: true };
  const t = e.title.length > 40 ? e.title.replace(/\s*\([^()]*\)\s*$/, '') || e.title : e.title;
  return { text: t, named: false };
}
const langOf = (s: string) => (/[\u0400-\u04FF]/.test(s) ? 'ru' : 'en');

/** A box: [time] title (the name on one line, or the title on up to two lines, the second smaller),
 * a small detail line only when there is something to say. No check circle: done / undo is behind a
 * tap (the task's panel, or the entry's menu), as on the wall board; a done one has a check mark, which only shows it. The box grows with its
 * content; long effort gives it some extra height. `who`: show who it is for (several people;
 * 'always': also one person). */
function box(e: DayEntry, { who = false as boolean | 'always', extra = '', cls: more = '' } = {}): string {
  shown.set(entryKey(e), e);
  const detail = [extra, detailOf({ ...e, time: null }, shortDay), who ? whoLabel(e, who === 'always') : ''].filter(Boolean).join(' · ');
  const t = boxTitle(e);
  const cls = ['box', 'fit-item', more, sizeOf(e) === 'big' && 's-big', e.done && 'done', e.important && 'important', dueNow(e) && 'due-now', e.from && 'carried', e.stale && 'stale'].filter(Boolean).join(' ');
  return `<div class="${cls}" style="--band:${bandColor(e)}" data-entry="${esc(entryKey(e))}" title="${esc(e.title)}">
    <div class="b-main" data-action="entry-open"><div class="b-title${t.named ? ' named' : ''}" lang="${langOf(t.text)}">${e.done ? doneMark(16) : ''}${e.time ? `<span class="b-time">${esc(e.time)}</span>` : ''}${lockMark(e)}${mdInline(t.text, { links: false })}</div>${detail ? `<div class="b-detail">${esc(detail)}</div>` : ''}</div></div>`;
}

/** A list line: day, time, short title, who. */
function listLine(e: DayEntry, { day = true, time = true, who = false as boolean | 'always', cls = '' } = {}): string {
  shown.set(entryKey(e), e);
  return `<div class="dl${e.done ? ' done' : ''}${cls ? ' ' + cls : ''}" data-entry="${esc(entryKey(e))}" data-action="entry-open">
    ${day ? `<span class="dl-day">${esc(wd(e.date))}</span>` : ''}${e.done ? doneMark(14) : ''}${time && e.time ? `<span class="dl-time">${esc(e.time)}</span>` : ''}
    <span class="dl-title" title="${esc(e.title)}">${lockMark(e)}${esc(e.name || e.title)}</span>${who && whoLabel(e, who === 'always') ? `<span class="dl-who">${esc(whoLabel(e, who === 'always'))}</span>` : ''}</div>`;
}

const msgData = (m: BoardMessage, date?: string) => `data-space="${esc(m.space)}" data-id="${esc(m.id)}"${date ? ` data-date="${esc(date)}"` : ''}`;
function messageBox(x: Showing): string {
  const m = x.message;
  return `<div class="box fit-item message" ${msgData(m, x.date)}>
    <div class="b-main" data-action="message-open"><div class="b-title">${esc(m.title)}</div>${m.by ? `<div class="b-detail">— ${esc(m.by)}</div>` : ''}</div></div>`;
}

/** Local "YYYY-MM-DD HH:MM" now. */
const nowLocal = () => { const d = new Date(); return `${todayStr()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
/** The messages of a Space on show now. */
export const showingNow = (sp: SpaceMeta): Showing[] => currentMessages(sp.messages, sp.plans, nowLocal());


// ---------- boards ----------
/** The boards in the sidebar, the first the default (shared/boards.ts). */
export const myBoards = (): BoardDef[] => boardsFor(S.user!.email, S.spaces);
/** The board a view shows: params space and name, or the default. */
export function boardOf(params: { space?: string; name?: string; board?: string }): BoardDef | undefined {
  if (params.board) return findBoard(S.spaces, params.board);
  if (params.space) return findBoard(S.spaces, params.name ? `${params.space}/${params.name}` : params.space);
  return myBoards()[0] ?? ALL_BOARD;
}
const isDefault = (b: BoardDef): boolean => boardKey(b) === boardKey(myBoards()[0] ?? ALL_BOARD);
export const boardHref = (b: BoardDef): string => (isDefault(b) || !b.space ? '#/board' : `#/board/${enc(b.space)}/${enc(b.name)}`);
/** A board: a column per person, or one flow. */
export function viewBoard(params: { space?: string; name?: string }): string {
  const b = boardOf(params);
  if (!b) return `<div class="empty"><div class="big">Board not found</div></div>`;
  return b.view === 'family' ? viewFamily(b) : viewDashboard(b);
}

// ---------- personal dashboard ----------
/** The overdue tail of a person: open tasks whose key date has passed, most recently overdue first. */
export function overdueOf(email: string | null, exclude: Set<string> = new Set()): Task[] {
  const t0 = todayStr();
  const keyDate = (t: Task) => (t.deadline && t.deadline < t0 ? t.deadline : t.due && t.due.date.slice(0, 10) < t0 ? t.due.date.slice(0, 10) : null);
  return openTasks().filter(t => keyDate(t) && (!email || concerns(t, email)) && !exclude.has(tkey(t)) && !t.due?.recurring)
    .sort((a, b) => keyDate(b)!.localeCompare(keyDate(a)!) || effectivePriority(a, t0) - effectivePriority(b, t0));
}

/** A box with list lines: what comes in the next days, what is completed. */
const linesBox = (title: string, lines: string[]) => (lines.length ? `<div class="box fit-item list-box"><div class="b-main"><div class="lb-title">${title}</div>${lines.join('')}</div></div>` : '');
/** The days after today as two boxes: Tomorrow (with times, no weekday), then Coming up (the
 * weekday, no times: the details have them). */
const nextBoxes = (later: DayEntry[], who: boolean | 'always' = false): string[] => {
  const t1 = shift(todayStr(), 1), shown = later.filter(e => !e.continued);
  return [
    linesBox('Tomorrow', shown.filter(e => e.date === t1).map(e => listLine(e, { day: false, who }))),
    linesBox('Coming up', shown.filter(e => e.date > t1).map(e => listLine(e, { time: false, who }))),
  ];
};
/** The overdue tail as one box: the count, a link to the Overdue screen. Kept when the rest is cut. */
const overdueBox = (n: number) => (n ? `<a class="box fit-item keep overdue-box" href="#/review"><div class="b-main"><div class="b-title named">${n} overdue</div><div class="b-detail">Re-date or drop them in Review →</div></div></a>` : '');

/** A personal board (shared/today.ts): three lanes, left to right by how much they matter now.
 * Now: messages, what is on or next in this part of the day, must-dos, what is left from a part of the day that is over.
 * Today: the parts of the day (past ones as crossed-out lines), then anytime to-dos, the overdue
 * count and a box of the completed ones. Coming: tomorrow and the rest of the week. Each lane is cut to the screen height; on a
 * phone the lanes scroll sideways. Across the board's Spaces: all of them, or those it names. */
export function viewDashboard(b: BoardDef): string {
  shown.clear();
  const me = S.user!.email;
  const t0 = todayStr();
  const ids = b.spaces === 'all' ? null : boardSpaceIds(b, S.spaces);
  const sps = daySpaces(ids ?? undefined);
  const home = primarySpace(me, S.spaces);
  const parts = partsOf(home ? daySpaces([home.id])[0] : undefined, t0);
  const mine = (e: DayEntry) => concernsMember(e, me);
  const today = assembleDay(sps, t0, t0, { carry: true }).filter(mine);
  const next = Array.from({ length: 6 }, (_, i) => shift(t0, i + 1));
  const later = next.flatMap(d => assembleDay(sps, d, t0).filter(mine)).filter(e => e.band === 'schedule' || e.date <= sundayOf(t0));
  const messages = S.spaces.filter(s => !ids || ids.includes(s.id)).flatMap(showingNow).filter(x => !Array.isArray(x.message.who) || messageFor(x.message, me));
  const shownTasks = new Set(today.flatMap(e => (e.task ? [tkey(e.task)] : [])));
  const overdue = overdueOf(me, shownTasks).filter(t => !ids || ids.includes(t.space));
  const d = new Date();
  const now = nowLocal().slice(11);
  const title = isDefault(b) ? null : b.title;
  const L = layoutToday(today, now, parts, sps);
  const nowLane = [
    ...messages.map(messageBox),
    ...L.next.map(n => box(n.entry, { who: true, cls: 'next keep', extra: inText(n.inMinutes) })),
    ...L.must.map(e => box(e, { who: true })),
    ...L.planned.map(e => box(e, { who: true, extra: thisPart(L.current!) })),
    ...L.left.map(e => box(e, { who: true, extra: e.time ? 'missed' : leftFrom(partOf(e, parts, sps)!) })),
    ...L.stillToday.map(e => box(e, { who: true, extra: 'still today' })),
  ].filter(Boolean);
  const head = (text: string, sub = '', cls = '') => `<div class="part-head fit-item${cls}">${esc(text)}${sub ? ` <span>${esc(sub)}</span>` : ''}</div>`;
  const todayLane: string[] = L.allDay.map(e => box(e, { who: true }));
  for (const { part, state, entries } of L.parts) {
    const span = part.end === '24:00' ? `from ${part.start}` : part.start === '00:00' ? `until ${part.end}` : `${part.start}–${part.end}`;
    todayLane.push(head(part.label, span, state === 'now' ? ' now' : state === 'past' ? ' past' : ''));
    let marked = state !== 'now';
    for (const e of entries) {
      const start = startOf(e, sps) ?? '99';
      if (!marked && start > now) { todayLane.push(`<div class="now-line fit-item"><span>${esc(now)}</span></div>`); marked = true; }
      todayLane.push(e.done || state === 'past' || (e.time && start < now) ? listLine(e, { day: false, cls: e.done ? '' : 'past' }) : box(e, { who: true }));
    }
    if (!marked) todayLane.push(`<div class="now-line fit-item"><span>${esc(now)}</span></div>`);
  }
  const todo = L.anytime.filter(e => !e.done);
  if (todo.length) todayLane.push(head('To do'), ...todo.map(e => box(e, { who: true })));
  todayLane.push(overdueBox(overdue.length), linesBox('Completed', L.anytime.filter(e => e.done).map(e => listLine(e, { day: false }))));
  const coming = nextBoxes(later).filter(Boolean);
  // On a phone an empty lane is hidden (.lane.empty), so the sideways scroll has fewer stops; with
  // every lane empty, Today stays to say so.
  const lanes = { now: nowLane.filter(Boolean), today: todayLane.filter(Boolean), coming };
  const allEmpty = !lanes.now.length && !lanes.today.length && !lanes.coming.length;
  const shownLanes = allEmpty ? 1 : Object.values(lanes).filter(l => l.length).length;
  const lane = (name: keyof typeof lanes, label: string, items: string[], empty: string) =>
    `<section class="lane lane-${name}${!items.length && !(allEmpty && name === 'today') ? ' lane-empty' : ''}"><div class="lane-head">${label}</div><div class="lane-flow" data-fit="${name}">${items.filter(Boolean).join('') || `<div class="faint dash-empty">${empty}</div>`}</div></section>`;
  const date = `${WD_LONG[d.getDay()]}, ${d.getDate()} ${MON_SHORT[d.getMonth()]}`;
  return `<div class="view-head"><div style="flex:1"><h1>${title ? esc(title) : date}</h1>${title ? `<div class="view-sub">${date}</div>` : ''}</div>
      <a class="btn small outline" href="#/week?person=${enc(me)}${ids ? `&board=${enc(boardKey(b))}` : ''}">My week</a></div>
    <div class="lanes${shownLanes === 1 ? ' single' : ''}">${lane('now', 'Now', lanes.now, 'Nothing urgent')}${lane('today', 'Today', lanes.today, 'Nothing planned')}${lane('coming', 'Coming', lanes.coming, 'Nothing this week')}</div>`;
}
/** Detail lines of efforts planned for a part of the day: now, and left over. */
const thisPart = (p: DayPart): string => ({ morning: 'this morning', day: 'today', evening: 'tonight' })[p.name] ?? `this ${p.label.toLowerCase()}`;
const leftFrom = (p: DayPart): string => ({ day: 'left from the day' })[p.name] ?? `left from the ${p.label.toLowerCase()}`;
/** How soon: "now", "in 40 min", "in 2 h 10 min". */
const inText = (m: number): string => (m <= 0 ? 'now' : m < 60 ? `in ${m} min` : `in ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`);

const sundayOf = (d: string) => shift(d, (7 - fromYmd(d).getDay()) % 7);

// ---------- family dashboard ----------
/** The family dashboard: a column per member of the board's Space (and All), each one flow like the
 * personal dashboard, across the Spaces the board names. */
export function viewFamily(b: BoardDef): string {
  shown.clear();
  const space = b.space, sp = spaceOf(space);
  if (!sp) return `<div class="empty"><div class="big">Space not found</div></div>`;
  const t0 = todayStr();
  const ids = boardSpaceIds(b, S.spaces), key = enc(boardKey(b));
  const sps = daySpaces(ids);
  const placed = (e: DayEntry): DayEntry => ({ ...e, who: boardWho(e, sps, space) });
  const today = assembleDay(sps, t0, t0, { carry: true }).map(placed);
  const later = Array.from({ length: 6 }, (_, i) => shift(t0, i + 1)).flatMap(d => assembleDay(sps, d, t0).map(placed))
    .filter(e => e.band === 'schedule' || e.date <= sundayOf(t0));
  const cols: { email: string | null; name: string }[] = [{ email: null, name: 'All' }, ...sp.members.map(m => ({ email: m.email, name: m.name }))];
  const inCol = (c: { email: string | null }) => (e: DayEntry) => (c.email ? Array.isArray(e.who) && e.who.includes(c.email) : forAll(e));
  const onBoard = S.spaces.filter(s => ids.includes(s.id)).flatMap(showingNow); // as the wall board
  const msgs = (c: { email: string | null }) => onBoard.filter(x => messageFor(x.message, c.email));
  const d = new Date();
  const col = (c: { email: string | null; name: string }) => {
    const mine = today.filter(inCol(c));
    const items = [
      ...msgs(c).map(messageBox),
      ...mine.filter(e => e.band === 'schedule').map(e => box(e, { who: !c.email })),
      ...mine.filter(e => e.band === 'todo').map(e => box(e, { who: !c.email })),
      ...nextBoxes(later.filter(inCol(c))),
    ].filter(Boolean);
    return `<div class="fam-col"><div class="fam-head"><a href="#/week?board=${key}${c.email ? `&person=${enc(c.email)}` : ''}">${esc(c.name)}</a></div>
      <div class="fam-flow" data-fit="fam:${esc(c.email || 'all')}">${items.join('')}</div></div>`;
  };
  return `<div class="view-head"><div style="flex:1"><h1>${esc(b.title)}</h1><div class="view-sub">${WD_LONG[d.getDay()]}, ${d.getDate()} ${MON_SHORT[d.getMonth()]}</div></div>
      <a class="btn small outline" href="#/week?board=${key}">Week</a></div>
    <div class="fam-grid" style="--cols:${cols.length}">${cols.map(col).join('')}</div>`;
}

// ---------- fitting to the screen ----------
// A dashboard has no scroll bars: a [data-fit] container gets the height left on the screen, and
// when its items do not fit, the last ones (except .keep) hide behind "+N more", which shows them
// all (then the page scrolls, like a list). Phones show the plain list.
const expanded = new Set<string>();
const fitId = (f: HTMLElement) => `${location.hash}|${f.dataset.fit}`;

export function fitDashboard(): void {
  for (const f of document.querySelectorAll<HTMLElement>('#view [data-fit]')) {
    f.querySelector('.more-box')?.remove();
    const items = [...f.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.classList.contains('fit-item'));
    for (const it of items) it.hidden = false;
    const free = expanded.has(fitId(f)) || matchMedia('(max-width: 767px)').matches;
    f.classList.toggle('free', free);
    if (free) { f.style.height = ''; continue; }
    // The height left in the scrolling container below the flow's top, less the view's bottom padding.
    const main = document.getElementById('main')!, view = document.getElementById('view')!;
    const offset = f.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
    const pad = parseFloat(getComputedStyle(view).paddingBottom) || 0;
    f.style.height = `${Math.max(240, main.clientHeight - offset - pad - 1)}px`;
    const over = () => f.scrollWidth > f.clientWidth + 1 || f.scrollHeight > f.clientHeight + 1;
    if (!over()) continue;
    const more = document.createElement('button');
    more.className = 'box more-box';
    more.dataset.action = 'fit-more';
    f.appendChild(more);
    let hidden = 0;
    for (let i = items.length - 1; i >= 0 && over(); i--) {
      if (items[i]!.classList.contains('keep')) continue;
      items[i]!.hidden = true;
      more.textContent = `+${++hidden} more`;
    }
  }
}

export function showAll(elt: HTMLElement): void {
  const f = elt.closest<HTMLElement>('[data-fit]');
  if (f) { expanded.add(fitId(f)); fitDashboard(); }
}

// ---------- week ----------
/** A person's week (person), or the whole board's (a family board without person: everyone, each
 * entry saying who it is for). Over a board's Spaces (board, or space: its first board), else all.
 * Yesterday and the six days ahead. */
export function viewWeek(params: { space?: string; board?: string; person?: string }): string {
  shown.clear();
  const b = params.board || params.space ? boardOf({ board: params.board ?? params.space }) : undefined;
  const fam = b?.view === 'family' ? b : undefined;
  const all = !!fam && !params.person;
  const email = params.person || S.user!.email;
  const t0 = todayStr();
  const sps = daySpaces(b && b.spaces !== 'all' ? boardSpaceIds(b, S.spaces) : undefined);
  const name = all ? fam!.title : fam ? memberName(fam.space, email) : email === S.user!.email ? S.user!.name : email;
  const days = Array.from({ length: 7 }, (_, i) => shift(t0, i - 1));
  const back = b ? boardHref(b) : '#/board';
  const who = all ? 'always' : false;
  const cols = days.map(d => {
    const day = assembleDay(sps, d, t0).map(e => (fam ? { ...e, who: boardWho(e, sps, fam.space) } : e)).filter(e => all || concernsMember(e, email));
    const dow = fromYmd(d).getDay(); // weekends lightly shaded; a fat line after Sunday, between two weeks
    return `<div class="wk-day${d === t0 ? ' today' : ''}${dow === 0 || dow === 6 ? ' weekend' : ''}${dow === 0 && d !== days[6] ? ' week-end' : ''}"><div class="wk-head">${esc(dayName(d))} <span class="faint">${fromYmd(d).getDate()}</span></div>
      ${day.filter(e => e.band === 'schedule').map(e => box(e, { who })).join('')}${day.filter(e => e.band === 'todo').map(e => box(e, { who })).join('')}</div>`;
  }).join('');
  return `<div class="view-head"><h1>${esc(name)}${all ? ': the week' : "'s week"}</h1><a class="btn small outline" href="${back}">← Back</a></div>
    <div class="wk-scroll"><div class="wk-grid">${cols}</div></div>`;
}

// ---------- review ----------
/** What needs a decision: Inbox (not placed yet), Overdue (placed, and the date passed), Plan ends (repeating
 * items planned up to a date in the next 7 days: extend or let end), Who? (shared tasks nobody is
 * assigned to yet). The sidebar counts Inbox, Overdue and Plan ends. */
export function reviewItems(): { inbox: Task[]; overdue: Task[]; ending: Task[]; who: Task[] } {
  const me = S.spaces.some(s => s.members.length > 1) ? S.user?.email ?? null : null;
  const open = openTasks();
  const inbox = open.filter(t => projectOf(t.space, t.projectId)?.inbox && !t.parentId && writable(t.space));
  // An Inbox task is listed once, in Inbox, even when its date passed: quick add dates it today
  // for convenience, and placing it is the decision that comes first (re-dating alone would keep it
  // unplaced). Overdue is then the placed tasks whose date passed.
  const overdue = overdueOf(me).filter(t => !projectOf(t.space, t.projectId)?.inbox);
  const shared = new Set(S.spaces.filter(s => s.members.length > 1).map(s => s.id));
  const who = open.filter(t => shared.has(t.space) && t.who === null && !t.parentId && !projectOf(t.space, t.projectId)?.inbox);
  const soon = shift(todayStr(), 7);
  const ending = open.filter(t => t.until && t.until <= soon && writable(t.space)).sort((a, b) => a.until!.localeCompare(b.until!));
  return { inbox, overdue, ending, who };
}

export function viewReview(): string {
  const { inbox, overdue, ending, who } = reviewItems();
  const rows = (list: Task[]) => `<ul class="tasks">${list.map(t => { S.listKeys.push(tkey(t)); return taskRow(t, { showProject: true }); }).join('')}</ul>`;
  let html = `<div class="view-head"><h1>Review</h1></div>
    <div class="view-sub">What needs a decision: place, date, assign or drop it.</div>`;
  if (inbox.length) html += group('g:rv-inbox', 'Inbox', rows(inbox), { count: inbox.length, collapsible: false, action: `<a class="action" href="#/inbox">Open</a>` });
  if (overdue.length) html += group('g:rv-overdue', 'Overdue', rows(overdue), { count: overdue.length, collapsible: false, action: `<button class="action" data-action="reschedule">Reschedule</button>` });
  if (ending.length) html += group('g:rv-ending', 'Plan ends', `<div class="faint" style="padding:0 0 6px">Planned until the date shown: extend the date in the details, or let it end.</div>${rows(ending)}`, { count: ending.length, collapsible: false });
  if (who.length) html += group('g:rv-who', 'Who?', rows(who), { count: who.length, collapsible: false });
  if (!inbox.length && !overdue.length && !ending.length && !who.length) html += `<div class="empty"><div class="big">Nothing to review</div></div>`;
  return html;
}

// ---------- actions ----------
const planUrl = (space: string, period: string) => `/api/plan/${enc(space)}/${enc(period)}`;

export async function toggleEntry(elt: HTMLElement): Promise<void> {
  const e = shown.get(elt.closest<HTMLElement>('[data-entry]')!.dataset.entry!);
  if (!e) return;
  const m = e.mark;
  if (m.kind === 'task') {
    const t = taskByKey(`${m.space}/${m.id}`);
    if (!t) return;
    if (t.done) await reopenTask(t); else await completeTask(t);
    return;
  }
  const op = { op: e.done ? 'undo' : 'done', list: m.list, ...(m.index !== undefined ? { index: m.index } : { what: m.what }) };
  await mutate(null, () => api('POST', planUrl(m.space, m.period), { ops: [op] }));
}

export function openEntry(elt: HTMLElement): void {
  const e = shown.get(elt.closest<HTMLElement>('[data-entry]')!.dataset.entry!);
  if (!e) return;
  if (e.task && e.mark.kind === 'task') { openDetail(e.task); return; } // its panel has the check circle
  if (e.event) { eventDialog(e.space, e.event, { e, elt }); return; }
  const l = e.line, task = e.task;
  menu(elt, [
    { label: e.done ? 'Undo' : 'Done', icon: icon.check(16), onClick: () => toggleEntry(elt) },
    ...(task ? [{ label: 'Open the task', icon: icon.arrowRight(16), onClick: () => openDetail(task) }] : []),
    ...(l && writable(l.space) ? [{ label: 'Remove from the plan', icon: icon.trash(16), danger: true, onClick: () => mutate(null, () => api('POST', planUrl(l.space, l.period), { ops: [{ op: 'remove', list: l.list, index: l.index }] })) }] : []),
  ]);
  if (e.note) toast(e.note);
}

/** Open an event by its path, from a goal or by its address. `day`: that occurrence, with its check
 * circle when it is on the page. */
export function openEvent(space: string, path: string, day?: string): void {
  const ev = spaceOf(space)?.events.find(x => x.path === path);
  if (!ev) { toast('This event is not in the calendar any more'); dropAddress(location.hash); return; }
  const key = day && [...shown].find(([, e]) => e.space === space && e.event?.path === path && e.date === day)?.[0];
  const elt = key && [...document.querySelectorAll<HTMLElement>('#view [data-entry]')].find(x => x.dataset.entry === key);
  eventDialog(space, ev, elt ? { e: shown.get(key)!, elt } : undefined, day);
}

/** A calendar event: done / undo for the occurrence it was opened from (the circle; none when opened from a
 * goal), who it is for and a short name for boards (the whole series; the calendar sync keeps them), and
 * the goals it serves. Title, times and place come from the calendar and are changed there. */
function eventDialog(space: string, ev: CalEvent, at?: { e: DayEntry; elt: HTMLElement }, day?: string): void {
  const sp = spaceOf(space), ro = !writable(space), l = at?.e.line;
  const canSave = !ro || goalSpacesOf(space).some(s => writable(s.id));
  // The occurrence it was opened from, else the event's own first day.
  const e = at?.e ?? { date: day ?? ev.start.slice(0, 10), time: ev.start.slice(11) || null, until: ev.end, done: false };
  const freq = /FREQ=(\w+)/.exec(ev.repeat || '')?.[1];
  const when = [`${at ? dayName(e.date) : dayLabel(e.date)}${e.time ? ` ${e.time}` : ''}${e.until && e.until.length > 10 && e.until.slice(0, 10) === e.date ? `–${e.until.slice(11, 16)}` : ''}`,
    freq ? `repeats ${({ DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' } as Record<string, string>)[freq] ?? freq.toLowerCase()}` : ''].filter(Boolean).join(' · ');
  const on = (email: string) => Array.isArray(ev.who) && ev.who.includes(email);
  const box = el(`<div class="modal dialog event-dialog">
    <div class="ev-head">${at ? `<button class="check pr4" data-r="done" ${ro ? 'disabled' : ''} aria-label="${e.done ? 'Done (undo)' : 'Mark done'}"><span class="ring${e.done ? ' done' : ''}">${icon.check(10)}</span></button>` : icon.calendar(24)}
      <h2>${esc(ev.title)}</h2></div>
    <div class="faint ev-facts">${esc(when)}${ev.location ? `<br>${esc(ev.location)}` : ''}<br>Calendar: ${esc(ev.calendar)}</div>
    <div class="field"><span>Who</span><div class="people">
      <button class="person-toggle${ev.who === 'all' ? ' on' : ''}" data-all ${ro ? 'disabled' : ''}>All</button>
      ${(sp?.members ?? []).map(m => `<button class="person-toggle${on(m.email) ? ' on' : ''}" data-email="${esc(m.email)}" ${ro ? 'disabled' : ''}>${esc(m.name)}</button>`).join('')}</div></div>
    <label class="field"><span>Short name for boards</span><input type="text" name="name" maxlength="60" value="${esc(ev.name || '')}" placeholder="${esc(ev.title)}" ${ro ? 'disabled' : ''}></label>
    ${goalsField(space, 'Goals: a check on it is progress')}
    <div class="dialog-foot">${ev.url ? `<a class="btn secondary" href="${esc(ev.url)}" target="_blank" rel="noopener">Open in calendar</a>` : ''}
      ${l && writable(l.space) ? `<button class="btn secondary" data-r="unplan">Remove from the plan</button>` : ''}
      <span style="flex:1"></span><button class="btn secondary" data-r="cancel">Cancel</button>${canSave ? '<button class="btn primary" data-r="ok">Save</button>' : ''}</div></div>`);
  const layer = openLayer(box), goals = goalsFieldOf(box, space, ev.path);
  setAddress(layer, itemHref('event', space, ev.path, at || day ? `day=${e.date}` : ''));
  const all = box.querySelector<HTMLElement>('[data-all]')!;
  const people = [...box.querySelectorAll<HTMLElement>('[data-email]')];
  all.onclick = () => { all.classList.toggle('on'); if (all.classList.contains('on')) people.forEach(b => b.classList.remove('on')); };
  people.forEach(b => { b.onclick = () => { b.classList.toggle('on'); all.classList.remove('on'); }; });
  if (at) box.querySelector<HTMLElement>('[data-r=done]')!.onclick = () => { layer.close(); toggleEntry(at.elt); };
  box.querySelector<HTMLElement>('[data-r=cancel]')!.onclick = () => layer.close();
  const unplan = box.querySelector<HTMLElement>('[data-r=unplan]');
  if (unplan && l) unplan.onclick = () => { layer.close(); void mutate(null, () => api('POST', planUrl(l.space, l.period), { ops: [{ op: 'remove', list: l.list, index: l.index }] })); };
  const ok = box.querySelector<HTMLElement>('[data-r=ok]');
  if (ok) ok.onclick = async () => {
    const who = all.classList.contains('on') ? 'all' : people.filter(b => b.classList.contains('on')).map(b => b.dataset.email!);
    const name = box.querySelector<HTMLInputElement>('input[name=name]')!.value.trim();
    layer.close();
    const next = Array.isArray(who) && !who.length ? null : who;
    if (!ro && (JSON.stringify(next) !== JSON.stringify(ev.who) || (name || null) !== ev.name)) await mutate(null, () => api('PATCH', `/api/events/${enc(space)}`, { path: ev.path, who: next, name: name || null }));
    await goals.save(ev.path);
  };
}

/** A tap on a message: its menu (dismissing it is behind the tap, like done on a box). */
export function openMessage(elt: HTMLElement): void {
  const b = elt.closest<HTMLElement>('.message')!;
  const m = messageOf(b);
  if (!m || !canChangeMessage(m)) return;
  menu(elt, [
    { label: m.repeating ? 'Done for today' : 'No longer relevant', icon: icon.check(16), onClick: () => dismissMessage(elt) },
    { label: 'Edit', icon: icon.edit(16), onClick: () => messageDialog(b.dataset.space, b.dataset.id) },
  ]);
}

const messageOf = (b: HTMLElement): BoardMessage | undefined => spaceOf(b.dataset.space!)?.messages.find(m => m.id === b.dataset.id);

export async function dismissMessage(elt: HTMLElement): Promise<void> {
  const b = elt.closest<HTMLElement>('.message')!;
  await mutate(null, () => api('POST', `/api/messages/${enc(b.dataset.space!)}/dismiss`, { id: b.dataset.id, ...(b.dataset.date ? { date: b.dataset.date } : {}) }));
}

// ---------- messages ----------
/** The Spaces messages can be posted to: shared ones the user can change. */
/** Anyone in a shared Space posts there, viewers too; a family board's Space comes first. */
export const messageSpaces = () => {
  const home = (id: string) => !shownElsewhere(id, S.spaces);
  return S.spaces.filter(s => s.members.length > 1).sort((a, b) => Number(home(b.id)) - Number(home(a.id)));
};
/** A viewer changes, dismisses and removes only the messages they posted. */
export const canChangeMessage = (m: BoardMessage): boolean => !!writable(m.space) || (!!S.user && m.by === S.user.name);

const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const WEEKDAY_NAMES: Record<string, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const fmtDate = (d: string) => { const x = fromYmd(d.slice(0, 10)); return `${WD_SHORT[x.getDay()]} ${x.getDate()} ${MON_SHORT[x.getMonth()]}${d.length > 10 ? ' ' + d.slice(11) : ''}`; };

/** When a message shows, in words: "every sat 07:00–10:00 · ends 15 Jul", "until Sun 7 Dec". */
function whenText(m: BoardMessage, x?: Showing): string {
  if (m.repeating) return [m.at!.replace(/(\d)-(\d)/, '$1–$2'), m.until && `ends ${fmtDate(m.until)}`].filter(Boolean).join(' · ');
  const to = x?.to ?? (m.until ? m.until : null);
  if (!to) return 'until removed';
  if (to.slice(0, 10) === todayStr()) return to.slice(11) === '23:59' || to.length === 10 ? 'until tonight' : `until ${to.slice(11)}`;
  return `until ${fmtDate(to.slice(11) === '23:59' ? to.slice(0, 10) : to)}`;
}

/** Every message of the shared Spaces: on the board now, coming, repeating. */
export function viewMessages(): string {
  shown.clear();
  const spaces = S.spaces.filter(s => s.members.length > 1);
  const canPost = messageSpaces().length > 0;
  const now = nowLocal();
  const row = (m: BoardMessage, x?: Showing) => `<div class="msg-row message" ${msgData(m, x?.date)}>
      <div class="msg-main" data-action="message-edit"><div class="msg-text">${m.repeating ? `<span class="msg-rep" title="Repeats">${icon.repeat(13)}</span>` : ''}${esc(m.title)}</div>
        <div class="faint msg-meta">${esc([Array.isArray(m.who) ? 'for ' + m.who.map(e => memberName(m.space, e)).join(', ') : 'for everyone', whenText(m, x), m.alert ? `alert ${m.alert}` : '', m.by ? 'from ' + m.by : ''].filter(Boolean).join(' · '))}</div></div>
      ${x && canChangeMessage(m) ? `<button class="btn small secondary" data-action="message-done">${m.repeating ? 'Done today' : 'Remove'}</button>` : ''}</div>`;
  let html = `<div class="view-head"><h1>Messages</h1>${canPost ? `<button class="btn small primary" data-action="announce">${icon.plus(14)} New message</button>` : ''}</div>
    <div class="view-sub">Shown on the Board for the days you choose, or on a schedule, to everyone or to the people you pick.</div>`;
  for (const sp of spaces) {
    const on = showingNow(sp);
    const onIds = new Set(on.map(x => x.message.id));
    const coming = sp.messages.filter(m => !m.repeating && !onIds.has(m.id) && (!m.at || m.at > now));
    const repeating = sp.messages.filter(m => m.repeating && !onIds.has(m.id));
    const part = (title: string, rows: string[]) => (rows.length ? `<div class="msg-part"><div class="msg-part-title">${title}</div>${rows.join('')}</div>` : '');
    const body = (on.length + coming.length + repeating.length)
      ? part('On the board now', on.map(x => row(x.message, x))) + part('Coming', coming.map(m => row(m))) + part('Repeating', repeating.map(m => row(m)))
      : '<div class="faint" style="padding:8px 0">No messages</div>';
    html += spaces.length > 1 ? group(`g:msg-${sp.id}`, esc(sp.name), body, { count: on.length || '', collapsible: false }) : `<div class="msg-list">${body}</div>`;
  }
  if (!spaces.length) html += `<div class="empty"><div class="big">Messages are for shared Spaces</div></div>`;
  return html;
}

const ALERT_MINUTES = [10, 30, 60, 120];

/** Emojis offered under a message's text: the usual chat faces and hearts, then family things. */
const EMOJI_FACES = ['😘', '🥰', '😍', '😊', '😂', '😅', '😉', '😎', '🤗', '🥳', '😢', '😭', '😮', '🤔', '😴', '🙏', '👍', '👏', '💪', '❤️', '💕', '💋'];
const EMOJI_THINGS = ['🍽️', '🛒', '🧺', '🧹', '🗑️', '🎂', '🎉', '⚠️', '⏰', '🚗', '🏫', '🎒', '⚽', '🎾', '🏊', '🎹', '💊', '🌧️'];

/** A rule the weekday picker can show: "every sat, sun 07:00-10:00" -> days and times. */
function weekdayRule(at: string | null): { days: string[]; from: string; to: string } | null {
  const s = parseShow(at);
  if (!s || !('rule' in s.at) || s.at.rule.unit !== 'weekdays' || (s.at.rule.n ?? 1) !== 1) return null;
  const days = s.at.rule.days.map(d => WEEKDAY_KEYS[(d + 6) % 7]!);
  return { days: WEEKDAY_KEYS.filter(k => days.includes(k)), from: s.from ?? '', to: s.to ?? '' };
}

/** New message, or edit one (`id`): text, for whom, and when: for some days from now, or on a
 * schedule (weekdays and a time window). */
export function messageDialog(first?: string, id?: string): void {
  const targets = messageSpaces();
  let space = first && targets.some(s => s.id === first) ? first : targets[0]?.id;
  if (!space) return;
  const old = id ? spaceOf(space)?.messages.find(m => m.id === id) : undefined;
  if (id && !old) return;
  const rule = old?.repeating ? weekdayRule(old.at) : null;
  const rawRule = old?.repeating && !rule ? old.at : null; // a rule the picker cannot show: edited as text
  let mode: 'days' | 'repeat' = old?.repeating ? 'repeat' : 'days';
  const oldAlert = parseAlert(old?.alert);
  const box = el(`<div class="modal dialog"><h2>${old ? 'Message' : 'Message to the family'}</h2>
    ${!old && targets.length > 1 ? `<label class="field"><span>Space</span><select data-r="space">${targets.map(s => `<option value="${esc(s.id)}"${s.id === space ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>` : ''}
    <label class="field"><span>Text</span><input type="text" name="text" maxlength="120" placeholder="Cutlets in the fridge" value="${esc(old?.title ?? '')}"></label>
    ${[EMOJI_FACES, EMOJI_THINGS].map(row => `<div class="emoji-row">${row.map(x => `<button type="button" class="emoji" data-emoji="${x}">${x}</button>`).join('')}</div>`).join('')}
    <div class="field"><span>For</span><div class="people" data-r="people"></div></div>
    <div class="field"><span>When</span><div class="people"><button class="person-toggle" data-mode="days">From now</button><button class="person-toggle" data-mode="repeat">Repeats</button></div></div>
    <div data-r="days" class="field"><div class="people">${[1, 2, 3, 7].map(n => `<button class="person-toggle" data-days="${n}">${n}d</button>`).join('')}</div>
      <span class="faint" data-r="until"></span></div>
    <div data-r="repeat">
      ${rawRule !== null ? `<label class="field"><span>Rule</span><input type="text" name="rule" value="${esc(rawRule)}"></label>`
        : `<div class="field"><div class="people">${WEEKDAY_KEYS.map(k => `<button class="person-toggle${rule?.days.includes(k) ? ' on' : ''}" data-wd="${k}">${WEEKDAY_NAMES[k]}</button>`).join('')}</div></div>
      <div class="field msg-times"><label><span>From</span><input type="time" name="from" value="${esc(rule?.from ?? '07:00')}"></label><label><span>To</span><input type="time" name="to" value="${esc(rule?.to ?? '')}"></label></div>`}
      <label class="field"><span>Ends (optional)</span><input type="date" name="ends" value="${esc(old?.repeating ? old.until ?? '' : '')}"></label>
      <label class="field"><span>Notes for the planner</span><textarea name="notes" rows="2" placeholder="Only on music school Saturdays: see context/…">${esc(old?.notes ?? '')}</textarea></label>
      <div class="faint">The planner skips days from the Space's context; a day is also skipped by tapping it done.</div>
    </div>
    <div class="field"><span>Alert on the board</span><div class="people"><button class="person-toggle" data-alert="off">Off</button><button class="person-toggle" data-alert="on">Beep</button></div></div>
    <div data-r="alert" class="field"><div class="msg-times"><label><span>From</span><input type="time" name="alert-at" value="${esc(oldAlert?.time ?? '')}"></label></div>
      <div class="people">${ALERT_MINUTES.map(n => `<button class="person-toggle" data-alert-min="${n}">${n < 60 ? `${n} min` : `${n / 60} h`}</button>`).join('')}</div>
      <span class="faint">A big notice over the whole board and a beep every 2 minutes, until someone taps Done.</span></div>
    <div class="dialog-foot">${old ? '<button class="btn danger" data-r="delete">Delete</button><span style="flex:1"></span>' : ''}<button class="btn secondary" data-r="cancel">Cancel</button><button class="btn primary" data-r="ok">${old ? 'Save' : 'Post'}</button></div></div>`);
  const layer = openLayer(box);
  if (old) setAddress(layer, itemHref('message', space, old.id));
  const $ = <T extends HTMLElement>(sel: string) => box.querySelector<T>(sel)!;
  const input = $<HTMLInputElement>('input[name=text]');
  input.focus();
  // an emoji goes in at the cursor (or replaces the selection), the cursor after it
  box.querySelectorAll<HTMLElement>('[data-emoji]').forEach(b => {
    b.onmousedown = ev => ev.preventDefault(); // keep the cursor in the text field
    b.onclick = () => {
      const x = b.dataset.emoji!, at = input.selectionStart ?? input.value.length, end = input.selectionEnd ?? at;
      const pad = at > 0 && !/\s$/.test(input.value.slice(0, at)) ? ' ' : '';
      input.setRangeText(pad + x, at, end, 'end');
      input.focus();
    };
  });
  const people = () => {
    // All (everyone) or the people picked: picking someone turns All off, nobody left turns it on
    const sel = new Set(Array.isArray(old?.who) ? old.who : []);
    $('[data-r=people]').innerHTML = `<button class="person-toggle${sel.size ? '' : ' on'}" data-all>All</button>`
      + spaceOf(space!)!.members.map(m => `<button class="person-toggle${sel.has(m.email) ? ' on' : ''}" data-email="${esc(m.email)}">${esc(m.name)}</button>`).join('');
    const all = $('[data-all]'), each = [...box.querySelectorAll<HTMLElement>('.person-toggle[data-email]')];
    all.onclick = () => { all.classList.add('on'); each.forEach(b => b.classList.remove('on')); };
    each.forEach(b => { b.onclick = () => { b.classList.toggle('on'); all.classList.toggle('on', !each.some(x => x.classList.contains('on'))); }; });
  };
  people();
  const pick = box.querySelector<HTMLSelectElement>('[data-r=space]');
  if (pick) pick.onchange = () => { space = pick.value; people(); };
  box.querySelectorAll<HTMLElement>('[data-wd]').forEach(b => { b.onclick = () => b.classList.toggle('on'); });
  // From now: 1d = to the end of today, 3d = to the end of the day after tomorrow; an edited
  // one-off keeps its end until a length is picked
  let until: string | null = old && !old.repeating ? old.until : shift(todayStr(), 2);
  const showUntil = () => {
    box.querySelectorAll<HTMLElement>('[data-days]').forEach(x => x.classList.toggle('on', !!until && shift(todayStr(), Number(x.dataset.days) - 1) === until));
    $('[data-r=until]').textContent = !until ? 'Shown until removed' : until.slice(0, 10) === todayStr() && until.length === 10 ? 'Shown until the end of today' : `Shown until ${until.length > 10 ? fmtDate(until) : `the end of ${fmtDate(until)}`}`;
  };
  box.querySelectorAll<HTMLElement>('[data-days]').forEach(b => { b.onclick = () => { until = shift(todayStr(), Number(b.dataset.days) - 1); showUntil(); }; });
  showUntil();
  const setMode = (m: typeof mode) => {
    mode = m;
    box.querySelectorAll<HTMLElement>('[data-mode]').forEach(x => x.classList.toggle('on', x.dataset.mode === m));
    $('[data-r=days]').hidden = m !== 'days';
    $('[data-r=repeat]').hidden = m !== 'repeat';
  };
  box.querySelectorAll<HTMLElement>('[data-mode]').forEach(b => { b.onclick = () => setMode(b.dataset.mode as typeof mode); });
  setMode(mode);
  const val = (name: string) => box.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name=${name}]`)?.value.trim() ?? '';
  // alert: off, or from a time for some minutes; the time defaults to the start of the message
  let alertOn = !!oldAlert, alertMin = oldAlert?.minutes ?? 30;
  const showAlert = () => {
    box.querySelectorAll<HTMLElement>('[data-alert]').forEach(x => x.classList.toggle('on', (x.dataset.alert === 'on') === alertOn));
    box.querySelectorAll<HTMLElement>('[data-alert-min]').forEach(x => x.classList.toggle('on', Number(x.dataset.alertMin) === alertMin));
    $('[data-r=alert]').hidden = !alertOn;
    const t = $<HTMLInputElement>('input[name=alert-at]');
    if (alertOn && !t.value) t.value = (mode === 'repeat' ? val('from') : '') || nowLocal().slice(11, 16);
  };
  box.querySelectorAll<HTMLElement>('[data-alert]').forEach(b => { b.onclick = () => { alertOn = b.dataset.alert === 'on'; showAlert(); }; });
  box.querySelectorAll<HTMLElement>('[data-alert-min]').forEach(b => { b.onclick = () => { alertMin = Number(b.dataset.alertMin); showAlert(); }; });
  showAlert();
  const save = async () => {
    const title = input.value.trim();
    if (!title) return input.focus();
    const who = [...box.querySelectorAll<HTMLElement>('.person-toggle.on[data-email]')].map(b => b.dataset.email!);
    let fields: Record<string, unknown>;
    if (mode === 'repeat') {
      let at = val('rule');
      if (rawRule === null) {
        const days = [...box.querySelectorAll<HTMLElement>('[data-wd].on')].map(b => b.dataset.wd!);
        if (!days.length) return toast('Pick the days it repeats on');
        const from = val('from'), to = val('to');
        at = `every ${days.join(', ')}${from ? ` ${from}${to ? `-${to}` : ''}` : ''}`;
      }
      fields = { at, until: val('ends') || null, notes: val('notes') || null };
    } else {
      fields = old && !old.repeating ? { until } : { at: null, until, notes: val('notes') || null }; // a new one-off shows from now
      if (!old || old.repeating) fields.at = nowLocal();
    }
    const alertAt = val('alert-at');
    if (alertOn && !alertAt) return toast('Pick the time the alert starts');
    fields.alert = alertOn ? alertText({ time: alertAt, minutes: alertMin }) : null;
    layer.close();
    if (old) await mutate(null, () => api('PATCH', `/api/messages/${enc(space!)}`, { id: old.id, title, who, ...fields }));
    else await mutate(null, () => api('POST', `/api/messages/${enc(space!)}`, { title, who, ...fields }));
  };
  $('[data-r=ok]').onclick = save;
  $('[data-r=cancel]').onclick = () => layer.close();
  const del = box.querySelector<HTMLElement>('[data-r=delete]');
  if (del && old) del.onclick = async () => { layer.close(); await mutate(null, () => api('DELETE', `/api/messages/${enc(space!)}`, { id: old.id })); };
  input.onkeydown = ev => { if (ev.key === 'Enter') save(); };
}
