// Dashboards (docs/dashboard.md): the personal dashboard (Today), the family dashboard (a shared
// Space's Overview), the person week, and the Overdue screen. Days are assembled by shared/day.ts;
// this file lays them out with the building blocks: box, list line, message box.
import { S, tkey, taskByKey, spaceOf, projectOf, writable, todayStr, memberName, openTasks, concerns, enc } from './core.ts';
import { api, mutate } from './api.ts';
import { esc, mdInline, colorOf } from './markup.ts';
import { icon } from './icons.ts';
import { el, menu, openLayer, toast } from './pickers.ts';
import { completeTask, reopenTask } from './actions.ts';
import { openDetail } from './detail.ts';
import { taskRow, group } from './views.ts';
import { assembleDay, boardWho, concernsMember, forAll, detailOf, dueNow, type DaySpace, type DayEntry } from '../shared/day.ts';
import { addDays, fromYmd, ymd, WD_SHORT, WD_LONG, MON_SHORT } from '../shared/dates.ts';
import { effectivePriority } from '../shared/model.ts';
import type { AnnouncementOut, Task } from '../shared/types.ts';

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
 * tap (the task's panel, or the entry's menu), as on the wall board. The box grows with its
 * content; long effort gives it some extra height. `who`: show who it is for (several people;
 * 'always': also one person). */
function box(e: DayEntry, { who = false as boolean | 'always' } = {}): string {
  shown.set(entryKey(e), e);
  const detail = [detailOf({ ...e, time: null }, shortDay), who ? whoLabel(e, who === 'always') : ''].filter(Boolean).join(' · ');
  const t = boxTitle(e);
  const cls = ['box', 'fit-item', sizeOf(e) === 'big' && 's-big', e.done && 'done', e.important && 'important', dueNow(e) && 'due-now', e.from && 'carried', e.stale && 'stale'].filter(Boolean).join(' ');
  return `<div class="${cls}" style="--band:${bandColor(e)}" data-entry="${esc(entryKey(e))}" title="${esc(e.title)}">
    <div class="b-main" data-action="entry-open"><div class="b-title${t.named ? ' named' : ''}" lang="${langOf(t.text)}">${e.time ? `<span class="b-time">${esc(e.time)}</span>` : ''}${lockMark(e)}${mdInline(t.text, { links: false })}</div>${detail ? `<div class="b-detail">${esc(detail)}</div>` : ''}</div></div>`;
}

/** A list line: day, time, short title, who. */
function listLine(e: DayEntry, { day = true, time = true, who = false as boolean | 'always' } = {}): string {
  shown.set(entryKey(e), e);
  return `<div class="dl${e.done ? ' done' : ''}" data-entry="${esc(entryKey(e))}" data-action="entry-open">
    ${day ? `<span class="dl-day">${esc(wd(e.date))}</span>` : ''}${time && e.time ? `<span class="dl-time">${esc(e.time)}</span>` : ''}
    <span class="dl-title" title="${esc(e.title)}">${lockMark(e)}${esc(e.name || e.title)}</span>${who && whoLabel(e, who === 'always') ? `<span class="dl-who">${esc(whoLabel(e, who === 'always'))}</span>` : ''}</div>`;
}

function messageBox(a: AnnouncementOut): string {
  return `<div class="box fit-item message" data-space="${esc(a.space)}" data-index="${a.index}" data-text="${esc(a.text)}">
    <div class="b-main" data-action="message-open"><div class="b-title">${esc(a.text)}</div>${a.author ? `<div class="b-detail">— ${esc(a.author)}</div>` : ''}</div></div>`;
}


// ---------- personal dashboard ----------
/** The overdue tail of a person: open tasks whose key date has passed, most recently overdue first. */
export function overdueOf(email: string | null, exclude: Set<string> = new Set()): Task[] {
  const t0 = todayStr();
  const keyDate = (t: Task) => (t.deadline && t.deadline < t0 ? t.deadline : t.due && t.due.date.slice(0, 10) < t0 ? t.due.date.slice(0, 10) : null);
  return openTasks().filter(t => keyDate(t) && (!email || concerns(t, email)) && !exclude.has(tkey(t)) && !t.due?.recurring)
    .sort((a, b) => keyDate(b)!.localeCompare(keyDate(a)!) || effectivePriority(a, t0) - effectivePriority(b, t0));
}

/** A box with list lines: what comes in the next days. */
const comingBox = (title: string, lines: string[]) => (lines.length ? `<div class="box fit-item list-box"><div class="b-main"><div class="lb-title">${title}</div>${lines.join('')}</div></div>` : '');
/** The days after today as two boxes: Tomorrow (with times, no weekday), then Coming up (the
 * weekday, no times: the details have them). */
const nextBoxes = (later: DayEntry[], who: boolean | 'always' = false): string[] => {
  const t1 = shift(todayStr(), 1), shown = later.filter(e => !e.continued);
  return [
    comingBox('Tomorrow', shown.filter(e => e.date === t1).map(e => listLine(e, { day: false, who }))),
    comingBox('Coming up', shown.filter(e => e.date > t1).map(e => listLine(e, { time: false, who }))),
  ];
};
/** The overdue tail as one box: the count, a link to the Overdue screen. Kept when the rest is cut. */
const overdueBox = (n: number) => (n ? `<a class="box fit-item keep overdue-box" href="#/review"><div class="b-main"><div class="b-title named">${n} overdue</div><div class="b-detail">Re-date or drop them in Review →</div></div></a>` : '');

/** A personal board: one flow (messages, the schedule in time order, to-dos, the overdue count,
 * the coming days) in as many columns as the width allows, cut to the screen height. Across all
 * Spaces (the Board), or of one personal Space (its Board). */
export function viewDashboard(space?: string): string {
  shown.clear();
  const me = S.user!.email;
  const t0 = todayStr();
  const sps = daySpaces(space ? [space] : undefined);
  const mine = (e: DayEntry) => concernsMember(e, me);
  const today = assembleDay(sps, t0, t0, { carry: true }).filter(mine);
  const next = Array.from({ length: 6 }, (_, i) => shift(t0, i + 1));
  const later = next.flatMap(d => assembleDay(sps, d, t0).filter(mine)).filter(e => e.band === 'schedule' || e.date <= sundayOf(t0));
  const messages = S.spaces.filter(s => !space || s.id === space).flatMap(s => s.announcements).filter(a => !a.for.length || a.for.includes(me));
  const shownTasks = new Set(today.flatMap(e => (e.task ? [tkey(e.task)] : [])));
  const overdue = overdueOf(me, shownTasks).filter(t => !space || t.space === space);
  const d = new Date();
  const sp = space ? spaceOf(space) : undefined;
  const items = [
    ...messages.map(messageBox),
    ...today.filter(e => e.band === 'schedule').map(e => box(e, { who: true })),
    ...today.filter(e => e.band === 'todo').map(e => box(e, { who: true })),
    overdueBox(overdue.length),
    ...nextBoxes(later),
  ].filter(Boolean);
  const date = `${WD_LONG[d.getDay()]}, ${d.getDate()} ${MON_SHORT[d.getMonth()]}`;
  return `<div class="view-head"><div style="flex:1"><h1>${sp ? esc(sp.name) : date}</h1>${sp ? `<div class="view-sub">${date}</div>` : ''}</div>
      <a class="btn small outline" href="#/week?person=${enc(me)}${space ? `&space=${enc(space)}` : ''}">My week</a></div>
    <div class="flow" data-fit="today">${items.join('') || '<div class="faint dash-empty">Nothing for today</div>'}</div>`;
}

const sundayOf = (d: string) => shift(d, (7 - fromYmd(d).getDay()) % 7);

// ---------- family dashboard ----------
/** The family dashboard: a column per person (and All), each one flow like the personal dashboard. */
export function viewFamily(space: string): string {
  shown.clear();
  const sp = spaceOf(space);
  if (!sp) return `<div class="empty"><div class="big">Space not found</div></div>`;
  const t0 = todayStr();
  const sps = daySpaces([space, ...S.spaces.filter(s => s.board === space).map(s => s.id)]); // and Spaces shown on this Board
  const placed = (e: DayEntry): DayEntry => ({ ...e, who: boardWho(e, sps, space) });
  const today = assembleDay(sps, t0, t0, { carry: true }).map(placed);
  const later = Array.from({ length: 6 }, (_, i) => shift(t0, i + 1)).flatMap(d => assembleDay(sps, d, t0).map(placed))
    .filter(e => e.band === 'schedule' || e.date <= sundayOf(t0));
  const cols: { email: string | null; name: string }[] = [{ email: null, name: 'All' }, ...sp.members.map(m => ({ email: m.email, name: m.name }))];
  const inCol = (c: { email: string | null }) => (e: DayEntry) => (c.email ? Array.isArray(e.who) && e.who.includes(c.email) : forAll(e));
  const msgs = (c: { email: string | null }) => sp.announcements.filter(a => (c.email ? a.for.includes(c.email) : !a.for.length));
  const d = new Date();
  const col = (c: { email: string | null; name: string }) => {
    const mine = today.filter(inCol(c));
    const items = [
      ...msgs(c).map(messageBox),
      ...mine.filter(e => e.band === 'schedule').map(e => box(e, { who: !c.email })),
      ...mine.filter(e => e.band === 'todo').map(e => box(e, { who: !c.email })),
      ...nextBoxes(later.filter(inCol(c))),
    ].filter(Boolean);
    return `<div class="fam-col"><div class="fam-head"><a href="#/week?space=${enc(space)}${c.email ? `&person=${enc(c.email)}` : ''}">${esc(c.name)}</a></div>
      <div class="fam-flow" data-fit="fam:${esc(c.email || 'all')}">${items.join('')}</div></div>`;
  };
  return `<div class="view-head"><div style="flex:1"><h1>${esc(sp.name)}</h1><div class="view-sub">${WD_LONG[d.getDay()]}, ${d.getDate()} ${MON_SHORT[d.getMonth()]}</div></div>
      <a class="btn small outline" href="#/week?space=${enc(space)}">Week</a></div>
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
/** A person's week (person), or the whole Space's (space without person: everyone, each entry
 * saying who it is for). Yesterday and the six days ahead. */
export function viewWeek(params: { space?: string; person?: string }): string {
  shown.clear();
  const all = !!params.space && !params.person;
  const email = params.person || S.user!.email;
  const t0 = todayStr();
  const sps = daySpaces(params.space ? [params.space, ...S.spaces.filter(s => s.board === params.space).map(s => s.id)] : undefined);
  const name = all ? spaceOf(params.space!)?.name ?? params.space! : params.space ? memberName(params.space, email) : email === S.user!.email ? S.user!.name : email;
  const days = Array.from({ length: 7 }, (_, i) => shift(t0, i - 1));
  const back = params.space ? `#/space/${enc(params.space)}` : '#/board';
  const who = all ? 'always' : false;
  const cols = days.map(d => {
    const day = assembleDay(sps, d, t0).map(e => (params.space ? { ...e, who: boardWho(e, sps, params.space) } : e)).filter(e => all || concernsMember(e, email));
    const dow = fromYmd(d).getDay(); // weekends lightly shaded; a fat line after Sunday, between two weeks
    return `<div class="wk-day${d === t0 ? ' today' : ''}${dow === 0 || dow === 6 ? ' weekend' : ''}${dow === 0 && d !== days[6] ? ' week-end' : ''}"><div class="wk-head">${esc(dayName(d))} <span class="faint">${fromYmd(d).getDate()}</span></div>
      ${day.filter(e => e.band === 'schedule').map(e => box(e, { who })).join('')}${day.filter(e => e.band === 'todo').map(e => box(e, { who })).join('')}</div>`;
  }).join('');
  return `<div class="view-head"><h1>${esc(name)}${all ? ': the week' : "'s week"}</h1><a class="btn small outline" href="${back}">← Back</a></div>
    <div class="wk-scroll"><div class="wk-grid">${cols}</div></div>`;
}

// ---------- review ----------
/** What needs a decision: Inbox (not placed yet), Overdue (the date passed), Plan ends (repeating
 * items planned up to a date in the next 7 days: extend or let end), Who? (shared tasks nobody is
 * assigned to yet). The sidebar counts Inbox, Overdue and Plan ends. */
export function reviewItems(): { inbox: Task[]; overdue: Task[]; ending: Task[]; who: Task[] } {
  const me = S.spaces.some(s => s.members.length > 1) ? S.user?.email ?? null : null;
  const open = openTasks();
  const inbox = open.filter(t => projectOf(t.space, t.projectId)?.inbox && !t.parentId && writable(t.space));
  const overdue = overdueOf(me);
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
  if (e.event) { eventDialog(e, elt); return; }
  const l = e.line, task = e.task;
  menu(elt, [
    { label: e.done ? 'Undo' : 'Done', icon: icon.check(16), onClick: () => toggleEntry(elt) },
    ...(task ? [{ label: 'Open the task', icon: icon.arrowRight(16), onClick: () => openDetail(task) }] : []),
    ...(l && writable(l.space) ? [{ label: 'Remove from the plan', icon: icon.trash(16), danger: true, onClick: () => mutate(null, () => api('POST', planUrl(l.space, l.period), { ops: [{ op: 'remove', list: l.list, index: l.index }] })) }] : []),
  ]);
  if (e.note) toast(e.note);
}

/** A calendar entry: done / undo for this occurrence (the circle), who it is for and a short name
 * for boards (the whole series; the calendar sync keeps them), and its links. Title, times and
 * place come from the calendar and are changed there. */
function eventDialog(e: DayEntry, elt: HTMLElement): void {
  const ev = e.event!, sp = spaceOf(e.space);
  const ro = !writable(e.space);
  const freq = /FREQ=(\w+)/.exec(ev.repeat || '')?.[1];
  const when = [`${dayName(e.date)}${e.time ? ` ${e.time}` : ''}${e.until && e.until.length > 10 && e.until.slice(0, 10) === e.date ? `–${e.until.slice(11, 16)}` : ''}`,
    freq ? `repeats ${({ DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' } as Record<string, string>)[freq] ?? freq.toLowerCase()}` : ''].filter(Boolean).join(' · ');
  const on = (email: string) => Array.isArray(ev.who) && ev.who.includes(email);
  const box = el(`<div class="modal dialog event-dialog">
    <div class="ev-head"><button class="check pr4" data-r="done" ${ro ? 'disabled' : ''} aria-label="${e.done ? 'Undo' : 'Done'}"><span class="ring" ${e.done ? 'style="background:var(--pc);color:var(--on-accent)"' : ''}>${icon.check(10)}</span></button>
      <h2>${esc(ev.title)}</h2></div>
    <div class="faint ev-facts">${esc(when)}${ev.location ? `<br>${esc(ev.location)}` : ''}<br>Calendar: ${esc(ev.calendar)}</div>
    <div class="field"><span>Who</span><div class="people">
      <button class="person-toggle${ev.who === 'all' ? ' on' : ''}" data-all ${ro ? 'disabled' : ''}>All</button>
      ${(sp?.members ?? []).map(m => `<button class="person-toggle${on(m.email) ? ' on' : ''}" data-email="${esc(m.email)}" ${ro ? 'disabled' : ''}>${esc(m.name)}</button>`).join('')}</div>
      <span class="faint">For the whole series. Nobody selected: not decided.</span></div>
    <label class="field"><span>Short name for boards</span><input type="text" name="name" maxlength="60" value="${esc(ev.name || '')}" placeholder="${esc(ev.title)}" ${ro ? 'disabled' : ''}></label>
    <div class="dialog-foot">${ev.url ? `<a class="btn secondary" href="${esc(ev.url)}" target="_blank" rel="noopener">Open in calendar</a>` : ''}
      ${e.line && writable(e.line.space) ? `<button class="btn secondary" data-r="unplan">Remove from the plan</button>` : ''}
      <span style="flex:1"></span><button class="btn secondary" data-r="cancel">Cancel</button>${ro ? '' : `<button class="btn primary" data-r="ok">Save</button>`}</div></div>`);
  const layer = openLayer(box);
  const all = box.querySelector<HTMLElement>('[data-all]')!;
  const people = [...box.querySelectorAll<HTMLElement>('[data-email]')];
  all.onclick = () => { all.classList.toggle('on'); if (all.classList.contains('on')) people.forEach(b => b.classList.remove('on')); };
  people.forEach(b => { b.onclick = () => { b.classList.toggle('on'); all.classList.remove('on'); }; });
  box.querySelector<HTMLElement>('[data-r=done]')!.onclick = () => { layer.close(); toggleEntry(elt); };
  box.querySelector<HTMLElement>('[data-r=cancel]')!.onclick = () => layer.close();
  const unplan = box.querySelector<HTMLElement>('[data-r=unplan]');
  const l = e.line;
  if (unplan && l) unplan.onclick = () => { layer.close(); void mutate(null, () => api('POST', planUrl(l.space, l.period), { ops: [{ op: 'remove', list: l.list, index: l.index }] })); };
  const ok = box.querySelector<HTMLElement>('[data-r=ok]');
  if (ok) ok.onclick = async () => {
    const who = all.classList.contains('on') ? 'all' : people.filter(b => b.classList.contains('on')).map(b => b.dataset.email!);
    const name = box.querySelector<HTMLInputElement>('input[name=name]')!.value.trim();
    layer.close();
    await mutate(null, () => api('PATCH', `/api/events/${enc(e.space)}`, { path: ev.path, who: Array.isArray(who) && !who.length ? null : who, name: name || null }));
  };
}

/** A tap on a message: its menu (removing it is behind the tap, like done on a box). */
export function openMessage(elt: HTMLElement): void {
  const b = elt.closest<HTMLElement>('.message')!;
  if (!writable(b.dataset.space!)) return;
  menu(elt, [{ label: 'No longer relevant', icon: icon.check(16), onClick: () => dismissMessage(elt) }]);
}

export async function dismissMessage(elt: HTMLElement): Promise<void> {
  const b = elt.closest<HTMLElement>('.message')!;
  await mutate(null, () => api('DELETE', `/api/announcements/${enc(b.dataset.space!)}/${b.dataset.index}`, { text: b.dataset.text }));
}

// ---------- messages ----------
/** The Spaces messages can be posted to: shared ones the user can change. */
export const messageSpaces = () => S.spaces.filter(s => s.members.length > 1 && writable(s.id));

/** Current messages of every shared Space: what each says, for whom, until when. */
export function viewMessages(): string {
  shown.clear();
  const spaces = S.spaces.filter(s => s.members.length > 1);
  const canPost = messageSpaces().length > 0;
  const until = (a: AnnouncementOut) => {
    if (!a.expires) return 'until removed';
    const d = fromYmd(a.expires.slice(0, 10));
    return a.expires.slice(0, 10) === todayStr() ? 'until tonight' : `until ${WD_LONG[d.getDay()]}, ${d.getDate()} ${MON_SHORT[d.getMonth()]}`;
  };
  const row = (a: AnnouncementOut) => `<div class="msg-row message" data-space="${esc(a.space)}" data-index="${a.index}" data-text="${esc(a.text)}">
      <div class="msg-main"><div class="msg-text">${esc(a.text)}</div>
        <div class="faint msg-meta">${esc([a.for.length ? 'for ' + a.for.map(e => memberName(a.space, e)).join(', ') : 'for everyone', until(a), a.author ? 'from ' + a.author : ''].filter(Boolean).join(' · '))}</div></div>
      ${writable(a.space) ? `<button class="btn small secondary" data-action="message-done">Remove</button>` : ''}</div>`;
  let html = `<div class="view-head"><h1>Messages</h1>${canPost ? `<button class="btn small primary" data-action="announce">${icon.plus(14)} New message</button>` : ''}</div>
    <div class="view-sub">Shown on the Board for the days you choose, to everyone or to the people you pick.</div>`;
  for (const sp of spaces) {
    const list = sp.announcements;
    const body = list.length ? list.map(row).join('') : '<div class="faint" style="padding:8px 0">No messages</div>';
    html += spaces.length > 1 ? group(`g:msg-${sp.id}`, esc(sp.name), body, { count: list.length || '', collapsible: false }) : `<div class="msg-list">${body}</div>`;
  }
  if (!spaces.length) html += `<div class="empty"><div class="big">Messages are for shared Spaces</div></div>`;
  return html;
}

/** Emojis offered under a message's text: the usual chat faces and hearts, then family things. */
const EMOJI_FACES = ['😘', '🥰', '😍', '😊', '😂', '😅', '😉', '😎', '🤗', '🥳', '😢', '😭', '😮', '🤔', '😴', '🙏', '👍', '👏', '💪', '❤️', '💕', '💋'];
const EMOJI_THINGS = ['🍽️', '🛒', '🧺', '🧹', '🗑️', '🎂', '🎉', '⚠️', '⏰', '🚗', '🏫', '🎒', '⚽', '🎾', '🏊', '🎹', '💊', '🌧️'];

export function announceDialog(first?: string): void {
  const targets = messageSpaces();
  let space = first && targets.some(s => s.id === first) ? first : targets[0]?.id;
  if (!space) return;
  const box = el(`<div class="modal dialog"><h2>Message to the family</h2>
    ${targets.length > 1 ? `<label class="field"><span>Space</span><select data-r="space">${targets.map(s => `<option value="${esc(s.id)}"${s.id === space ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>` : ''}
    <label class="field"><span>Text</span><input type="text" name="text" maxlength="120" placeholder="Cutlets in the fridge"></label>
    ${[EMOJI_FACES, EMOJI_THINGS].map(row => `<div class="emoji-row">${row.map(x => `<button type="button" class="emoji" data-emoji="${x}">${x}</button>`).join('')}</div>`).join('')}
    <div class="field"><span>For</span><div class="people" data-r="people"></div>
      <span class="faint">Nobody selected: everyone</span></div>
    <div class="field"><span>For how long</span><div class="people">${[1, 2, 3, 7].map(n => `<button class="person-toggle${n === 3 ? ' on' : ''}" data-days="${n}">${n}d</button>`).join('')}</div>
      <span class="faint" data-r="until"></span></div>
    <div class="dialog-foot"><button class="btn secondary" data-r="cancel">Cancel</button><button class="btn primary" data-r="ok">Post</button></div></div>`);
  const layer = openLayer(box);
  const input = box.querySelector('input')!;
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
    box.querySelector<HTMLElement>('[data-r=people]')!.innerHTML = spaceOf(space!)!.members.map(m => `<button class="person-toggle" data-name="${esc(m.name)}">${esc(m.name)}</button>`).join('');
    box.querySelectorAll<HTMLElement>('.person-toggle[data-name]').forEach(b => { b.onclick = () => b.classList.toggle('on'); });
  };
  people();
  const pick = box.querySelector<HTMLSelectElement>('[data-r=space]');
  if (pick) pick.onchange = () => { space = pick.value; people(); };
  // 1d = to the end of today, 3d = to the end of the day after tomorrow
  let days = 3;
  const lastDay = () => shift(todayStr(), days - 1);
  const showUntil = () => { const d = fromYmd(lastDay()); box.querySelector<HTMLElement>('[data-r=until]')!.textContent = `Shown until the end of ${days === 1 ? 'today' : `${WD_LONG[d.getDay()]}, ${d.getDate()} ${MON_SHORT[d.getMonth()]}`}`; };
  box.querySelectorAll<HTMLElement>('[data-days]').forEach(b => { b.onclick = () => {
    days = Number(b.dataset.days);
    box.querySelectorAll<HTMLElement>('[data-days]').forEach(x => x.classList.toggle('on', x === b));
    showUntil();
  }; });
  showUntil();
  const save = async () => {
    const text = input.value.trim();
    if (!text) return input.focus();
    const who = [...box.querySelectorAll<HTMLElement>('.person-toggle.on[data-name]')].map(b => b.dataset.name!);
    layer.close();
    await mutate(null, () => api('POST', `/api/announcements/${enc(space!)}`, { text, who, until: lastDay() }));
  };
  box.querySelector<HTMLElement>('[data-r=ok]')!.onclick = save;
  box.querySelector<HTMLElement>('[data-r=cancel]')!.onclick = () => layer.close();
  input.onkeydown = ev => { if (ev.key === 'Enter') save(); };
}

