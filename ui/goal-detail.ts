// An open goal: a dialog over the page with an address of its own, #/goal/<space>/<name>. ?at=<record>
// (or ?from=&to=, ?before=<day>) scrolls to records and highlights them; ?in=<period> shows a past period's line.
import { S, afterRender, enc, occurrenceLabel, projectOf, spaceOf, todayStr, writable } from './core.ts';
import { api, mutate } from './api.ts';
import { esc, hash, md, mdInline } from './markup.ts';
import { icon } from './icons.ts';
import { confirmDialog, el, menu, openLayer, toast, type Layer, type MenuItem } from './pickers.ts';
import { beforeStack, dayLabel, layoutLines, markIcon, markLine, openStar, star } from './goal-marks.ts';
import { formGoal, formHtml, startForm, stopForm, type FormRecord } from './goal-form.ts';
import { focusOps, goalHref, goalRefs as refs, goalsUrl, goalUrl, SCALE_NAME } from './goals.ts';
import { goalDialog, linkButtons, linkPicker } from './goal-edit.ts';
import { setAddress, isTopItem, closeQuietly } from './address.ts';
import { openEvent } from './dashboard.ts';
import { openCompleted } from './completed.ts';
import { openQuickAdd } from './quickadd-ui.ts';
import { refTo, splitRef } from '../shared/ids.ts';
import { periodLabel, periodOf } from '../shared/rhythm.ts';
import type { GoalDetail, GoalFields, GoalRecord, GoalsPage, Renamed } from '../shared/types.ts';

interface Show { at?: string | undefined; from?: string | undefined; to?: string | undefined; before?: string | undefined; in?: string | undefined }
interface Open { space: string; id: string; show: Show; scroll: boolean; data: GoalDetail | null; tag: string; loading: boolean; layer: Layer; box: HTMLElement }
let open: Open | null = null;

const tagNow = () => `${S.stateTag} ${todayStr()}`;

function closeGoal(): void { open?.layer.close(); }

export function openGoal(space: string, id: string, show: Show): void {
  if (open && !isTopItem(open.layer)) closeQuietly(open.layer); // under an open task
  if (!open) {
    const box = el('<div class="modal goal-dialog"></div>');
    const layer = openLayer(box, { full: true, onClose: () => {
      open = null;
      stopForm('open'); stopForm('edit');
    } });
    open = { space, id, show, scroll: true, data: null, tag: '', loading: false, layer, box };
    box.addEventListener('click', onClick);
  } else {
    if (open.id !== id || open.space !== space) { stopForm('open'); stopForm('edit'); open.data = null; }
    Object.assign(open, { space, id, show, scroll: true });
  }
  setAddress(open.layer, location.hash); // always opened by its address
  void load();
}

/** What happened: the form, opened by its link. */
function newForm(space: string, id: string): void {
  startForm('open', { key: `${space}/${id}`, space, goal: id, onDone: g => { if (g) set(g); else draw(); } });
  draw();
  document.getElementById('mark-open')?.focus();
}

/** Show what a change answered with (the period in view stays). */
function set(g: GoalDetail): void { if (open && open.id === g.id && !open.show.in) { open.data = g; draw(); } }

async function load(): Promise<void> {
  const x = open;
  if (!x || x.loading) return;
  x.loading = true;
  x.tag = tagNow();
  const { space, id, show } = x;
  try {
    const g = await api<GoalDetail>('GET', `${goalUrl(space, id)}${show.in ? `?period=${enc(show.in)}` : ''}`);
    x.loading = false;
    if (open !== x) return;
    if (x.id !== id || x.space !== space || x.show.in !== show.in) { void load(); return; }
    x.data = g;
    draw();
  } catch (e) {
    x.loading = false;
    if (open !== x) return;
    if (!x.data) { x.layer.close(); toast((e as Error).message, { error: true }); }
  }
}
// After every render of the app: something may have changed.
afterRender.add(() => { layoutLines(); if (open && open.tag !== tagNow()) void load(); });

const sourceOf = (g: GoalDetail, r: GoalRecord): string => (r.from === 'goal' ? `<span class="src">${star(13)} ${esc(r.goal?.label ?? '')}</span>`
  : r.event ? `<span class="src">event${r.event.space ? ` in ${esc(spaceOf(r.event.space)?.name ?? r.event.space)}` : ''}${r.by ? `, ${esc(r.by)}` : ''}</span>`
  : r.task ? `<span class="src">${g.links.some(l => l.path === refTo(g.space, r.task!.space ?? g.space, r.task!.id)) ? 'task' : esc(r.task.project)}${r.task.space ? ` in ${esc(spaceOf(r.task.space)?.name ?? r.task.space)}` : ''}${r.by ? `, ${esc(r.by)}` : ''}</span>` : '');

/** What the goal aims for, reached or not: a list of its own, since most of the history is progress. A tap on an
 * empty star asks how it was met. */
function resultRow(g: GoalDetail, r: GoalDetail['results'][number], ro: boolean): string {
  if (open && formGoal('edit') === `${open.space}/${g.id} results ${r.id}`) return `<div class="g-rec editing">${formHtml('edit')}</div>`;
  const mark = r.date ? star(20) : openStar(20), text = mdInline(r.text, { links: ro });
  return `<div class="g-rec${r.date ? ' result' : ''}" data-result="${esc(r.id)}">${ro ? `<span class="r-mark">${mark}</span><div class="r-text">${text}</div>`
    : `<button class="r-mark" data-g="${r.date ? 'result' : 'reach'}" title="${r.date ? 'Reached' : 'Reached?'}">${mark}</button><button class="r-text" data-g="result">${text}</button>`}
    ${r.date ? `<span class="r-side">${esc(dayLabel(r.date))}</span>` : ''}</div>`;
}

function recordRow(g: GoalDetail, r: GoalRecord, ro: boolean, hl: Set<string>): string {
  const editing = !!open && formGoal('edit') === `${open.space}/${g.id} ${r.id}`;
  if (editing && r.from === 'written') return `<div class="g-rec editing">${formHtml('edit')}</div>`;
  const tap = r.from === 'written' ? r.own && !ro : true;
  return `<div class="g-rec ${r.kind}${hl.has(r.id) ? ' hl' : ''}" data-record="${esc(r.id)}"><span class="r-mark">${markIcon(r.kind, 20)}</span>
    ${tap ? `<button class="r-text" data-g="record">` : '<div class="r-text">'}${mdInline(r.text, { links: !tap })}${tap ? '</button>' : '</div>'}
    <span class="r-side">${(r.from === 'task' || r.from === 'event') && !ro && !editing ? '<button class="quiet-link r-raise" data-g="raise" title="More than progress: say what was reached">A result…</button>' : ''}${sourceOf(g, r)}${sourceOf(g, r) ? ' · ' : ''}${esc(dayLabel(r.date))}${r.occurrence ? `, for ${esc(occurrenceLabel(r.occurrence))}` : ''}</span></div>${editing ? `<div class="g-rec editing">${formHtml('edit')}</div>` : ''}`;
}

function highlighted(g: GoalDetail, s: Show): Set<string> {
  const all = g.history.flatMap(h => h.records).toReversed(); // oldest first
  if (s.at) {
    const hit = all.find(r => r.id === s.at) ?? all.find(r => r.id.split('~')[0] === s.at); // the time alone finds one too
    return new Set(hit ? [hit.id] : []);
  }
  const a = all.findIndex(r => r.id === s.from), b = all.findIndex(r => r.id === s.to);
  return new Set(a >= 0 && b >= 0 ? all.slice(a, b + 1).filter(r => r.kind === 'progress').map(r => r.id) : []);
}

function draw(): void {
  const x = open, g = x?.data;
  if (!x || !g) return;
  const { space, box } = x, ro = !writable(space);
  const focused = document.activeElement?.id, caret = (document.activeElement as HTMLInputElement | null)?.selectionStart, top = box.scrollTop;
  const hl = highlighted(g, x.show);
  const href = (query: string) => esc(goalHref(space, g.id, query + (x.show.in ? `&in=${enc(x.show.in)}` : '')));
  const since = g.total.since && periodLabel(periodOf('month', g.total.since), todayStr());
  const link = (l: GoalDetail['links'][number]) => {
    const at = l.space ?? space, { path } = splitRef(l.path), p = l.kind === 'project' ? projectOf(at, path) : undefined;
    const where = l.space ? ` <span class="faint">in ${esc(spaceOf(l.space)?.name ?? l.space)}</span>` : '';
    return (p ? `<a href="#/project/${esc(at)}/${esc(p.id)}">${p.inbox ? icon.inbox(13) : hash(p.color, 14)} ${esc(l.title)}</a>`
      : l.kind === 'task' ? `<button class="as-link${l.done ? ' done' : ''}" data-g="task" data-space="${esc(at)}" data-id="${esc(path)}">${esc(l.title)}</button>`
      : l.kind === 'event' ? `<button class="as-link${l.done ? ' done' : ''}" data-g="event" data-space="${esc(at)}" data-id="${esc(path)}">${icon.calendar(13)} ${esc(l.title)}</button>`
      : `<span class="faint" title="${l.kind === 'project' ? 'Deleted project' : l.space ? 'Deleted, or you cannot open it any more' : 'It is not there any more'}">${esc(l.title)}${l.kind === 'missing' && l.space ? ' (not available)' : ''}</span>`) + where;
  };
  box.innerHTML = `
    <div class="gd-head"><span class="faint">${esc(g.label ?? 'Not in focus')}${g.carried ? ` · from ${esc(g.carried.label)}` : g.label && !g.focus && !x.show.in ? ' · not in focus now' : ''}</span><span class="grow"></span>
      ${ro ? '' : `<button class="icon-btn" data-g="more" title="More" aria-label="More">${icon.more()}</button>`}<button class="icon-btn" data-g="close" title="Close" aria-label="Close">${icon.close()}</button></div>
    <h2>${mdInline(g.title)}</h2>
    ${g.for.length ? `<div class="g-for">→ ${refs(space, g.for)}</div>` : ''}
    ${g.vision ? `<h3>Vision</h3><div class="md g-vision">${md(g.vision)}</div>` : ''}
    ${g.results.length ? `<h3>Results</h3>${g.results.map(r => resultRow(g, r, ro)).join('')}` : ''}
    ${ro ? '' : formGoal('open') === `${space}/${g.id} results` ? formHtml('open') : `<div class="g-add">${g.vision ? '' : '<button class="quiet-link" data-g="vision">Add vision…</button>'}<button class="quiet-link" data-g="new-result">Add result…</button></div>`}
    ${g.dates && g.marks.length ? `<div class="g-line">${beforeStack(g.before, href(`before=${g.dates.from}`))}${markLine(`open ${g.id}`, { ...g.dates, marks: g.marks, href })}</div>` : ''}
    <div class="g-total">${g.total.result ? `${star(15)} ${g.total.result} ` : ''}${g.total.progress ? `${markIcon('progress', 15)} ${g.total.progress} ` : ''}${since ? `since ${esc(since)}` : 'Nothing yet'}</div>
    ${ro ? '' : formGoal('open') === `${space}/${g.id}` ? formHtml('open') : '<button class="text-link" data-g="new">Record progress…</button>'}
    <div class="g-history">${g.history.map(h => `<h3>${esc(h.label)}</h3>${h.records.map(r => recordRow(g, r, ro, hl)).join('')}`).join('')}</div>
    <dl class="g-links">
      ${g.links.length || !ro ? `<dt>Linked</dt><dd>${g.links.map(link).join(' · ')}${ro ? '' : `<span class="add-links">${linkButtons(space, 'quiet-link', 'data-g="link"')}</span>`}</dd>` : ''}
      ${g.movedBy.length ? `<dt>Moved by</dt><dd>${refs(space, g.movedBy)}</dd>` : ''}</dl>
    ${ro ? '' : `<button class="btn secondary small" data-g="add-task">${icon.plus(14)} Add task</button>`}`;
  layoutLines();
  box.scrollTop = top;
  if (focused?.startsWith('mark-')) { const i = document.getElementById(focused) as HTMLInputElement | null; i?.focus(); i?.setSelectionRange(caret ?? null, caret ?? null); }
  if (x.scroll) {
    x.scroll = false;
    const days = g.history.flatMap(h => h.records);
    const first = x.show.before ? days.find(r => r.date < x.show.before!)?.id : days.find(r => hl.has(r.id))?.id;
    if (first) [...box.querySelectorAll<HTMLElement>('[data-record]')].find(r => r.dataset.record === first)?.scrollIntoView({ block: x.show.before ? 'start' : 'center' });
  }
}

const patch = async (fields: GoalFields): Promise<void> => {
  const x = open!;
  const g = await mutate(null, () => api<GoalDetail & { renamed?: Renamed }>('PATCH', goalUrl(x.space, x.id), fields));
  if (open !== x) return;
  if (g.id !== x.id) { // renamed: its address too
    x.id = g.id;
    setAddress(x.layer, goalHref(x.space, g.id), true);
  }
  x.show = {};
  set(g);
};
const quiet = (p: Promise<unknown>): void => { p.catch(() => {}); }; // mutate has shown the error

function onClick(e: Event): void {
  const b = (e.target as Element).closest<HTMLElement>('[data-g]'), x = open, g = x?.data;
  if (!b || !x || !g) return;
  const record = () => g.history.flatMap(h => h.records).find(r => r.id === b.closest<HTMLElement>('[data-record]')!.dataset.record)!;
  const result = (reached?: boolean) => {
    const id = b.closest<HTMLElement>('[data-result]')!.dataset.result!, r = g.results.find(x => x.id === id)!;
    const rec: FormRecord = g.history.flatMap(h => h.records).find(x => x.id === id) ?? { ...r, kind: 'result' };
    startForm('edit', { key: `${x.space}/${g.id} results ${id}`, space: x.space, goal: g.id, record: rec, reached: reached ?? !!r.date, onDone: n => { if (n) set(n); else draw(); } });
    draw();
    document.getElementById('mark-edit')?.focus();
  };
  switch (b.dataset.g) {
    case 'result': result(); break;
    case 'reach': result(true); break;
    case 'new-result':
      startForm('open', { key: `${x.space}/${g.id} results`, space: x.space, goal: g.id, reached: false, onDone: n => { if (n) set(n); else draw(); } });
      draw();
      document.getElementById('mark-open')?.focus();
      break;
    case 'vision': goalDialog(x.space, g, { onSave: patch, focus: 'vision' }); break;
    case 'close': x.layer.close(); break;
    case 'new': newForm(x.space, g.id); break;
    case 'task': void openCompleted(b.dataset.space!, b.dataset.id!); break;
    case 'event': openEvent(b.dataset.space!, b.dataset.id!); break;
    case 'record': {
      const r = record();
      if (r.from === 'goal') location.hash = goalHref(x.space, r.goal!.id, `at=${enc(r.id.slice(r.id.lastIndexOf('@') + 1))}`);
      else if (r.from === 'task') void openCompleted(r.task!.space ?? x.space, r.task!.id);
      else if (r.from === 'event') openEvent(r.event!.space ?? x.space, r.event!.id);
      else { startForm('edit', { key: `${x.space}/${g.id} ${r.id}`, space: x.space, goal: g.id, record: r, onDone: n => { if (n) set(n); else draw(); } }); draw(); document.getElementById('mark-edit')?.focus(); }
      break;
    }
    case 'raise': {
      const r = record();
      startForm('edit', { key: `${x.space}/${g.id} ${r.id}`, space: x.space, goal: g.id, raise: r.id, text: `${r.text}: `, onDone: n => { if (n) set(n); else draw(); } });
      draw();
      document.getElementById('mark-edit')?.focus();
      break;
    }
    case 'link': linkPicker(b, x.space, g.links.map(l => l.path), l => quiet(patch({ links: [...g.links.map(x => x.path), l.path] }))); break;
    case 'add-task': openQuickAdd({ space: x.space, tab: 'task', goal: { id: g.id, title: g.title } }); break;
    case 'more': moreMenu(b, x.space, g); break;
  }
}

function moreMenu(anchor: Element, space: string, g: GoalDetail): void {
  const scales = (spaceOf(space)?.goals ?? []).concat('life').filter(k => k !== g.scale);
  const now = g.scale && periodOf(g.scale, todayStr());
  const over = !!g.dates && g.dates.to < todayStr(); // the last period, still shown: only what comes next can change
  const period = g.focus && g.period && !over ? g.period : now;
  const inPeriod = g.focus && !g.carried && !over && period;
  const move = (step: number) => quiet((async () => {
    const page = await api<GoalsPage>('GET', `${goalsUrl(space)}?period=${enc(period!)}`);
    const own = page.periods[0]!.goals.filter(c => !c.carried), i = own.findIndex(c => c.id === g.id);
    if (own[i + step]) await focusOps(space, period!, { op: 'focus', goal: g.id, index: i + step });
  })());
  const items: MenuItem[] = [
    { label: 'Edit…', icon: icon.edit(16), onClick: () => goalDialog(space, g, { onSave: patch }) },
    { label: 'Move to another scale…', icon: icon.arrowRight(16), onClick: () => { menu(anchor, scales.map(k => ({ label: SCALE_NAME[k], onClick: () => quiet(focusOps(space, periodOf(k, todayStr()), { op: 'focus', goal: g.id, rescale: true })) }))); } },
    ...(inPeriod ? [{ label: 'Move up', icon: icon.up(16), onClick: () => move(-1) }, { label: 'Move down', icon: icon.down(16), onClick: () => move(1) }] : []),
    ...(inPeriod ? [{ label: 'Remove from focus', icon: icon.close(16), onClick: () => quiet(focusOps(space, period, { op: 'unfocus', goal: g.id }).then(() => {
      toast('Removed from focus: its history stays', { action: 'Undo', onAction: () => quiet(focusOps(space, period, { op: 'focus', goal: g.id })) });
    })) }]
      : period ? [{ label: `${g.focus ? 'Keep' : 'Take up again'} for ${periodLabel(period, todayStr())}`, icon: icon.check(16), onClick: () => quiet(focusOps(space, period, { op: 'focus', goal: g.id })) }] : []),
    '-',
    { label: 'Delete', icon: icon.trash(16), danger: true, onClick: () => quiet((async () => {
      if (!await confirmDialog('Delete goal?', `<b>${esc(g.title)}</b> and its history will be deleted, also from past periods. To stop focusing on it, remove it from focus instead.`)) return;
      await mutate(null, async () => { const r = await api('DELETE', goalUrl(space, g.id)); closeGoal(); return r; });
      toast('Goal deleted');
    })()) },
  ];
  menu(anchor, items);
}
