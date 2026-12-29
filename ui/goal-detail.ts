// An open goal: a dialog over the page with an address of its own, #/goal/<space>/<name>. ?at=<record>
// (or ?from=&to=, ?before=<day>) scrolls to records and highlights them; ?in=<period> shows a past period's line.
import { S, afterRender, enc, occurrenceLabel, projectOf, rerender, spaceOf, todayStr, writable } from './core.ts';
import { api, mutate } from './api.ts';
import { esc, hash, md, mdInline } from './markup.ts';
import { icon } from './icons.ts';
import { confirmDialog, el, menu, openLayer, popover, toast, type Layer, type MenuItem } from './pickers.ts';
import { beforeStack, dayLabel, layoutLines, markIcon, markLine, star } from './goal-marks.ts';
import { formGoal, formHtml, mark, startForm, stopForm } from './goal-form.ts';
import { focusOps, goalHref, goalsUrl, goalUrl } from './goals.ts';
import { openCompleted } from './completed.ts';
import { openQuickAdd } from './quickadd-ui.ts';
import { periodLabel, periodOf, type PeriodKind } from '../shared/rhythm.ts';
import type { GoalDetail, GoalFields, GoalRecord, GoalRef, GoalsPage, Renamed } from '../shared/types.ts';

interface Show { at?: string | undefined; from?: string | undefined; to?: string | undefined; before?: string | undefined; in?: string | undefined }
interface Open { space: string; id: string; show: Show; scroll: boolean; data: GoalDetail | null; tag: string; loading: boolean; layer: Layer; box: HTMLElement }
let open: Open | null = null;

const SCALE_NAME: Record<PeriodKind, string> = { week: 'Week', month: 'Month', season: 'Season', year: 'Year', life: 'Life' };
const tagNow = () => `${S.stateTag} ${todayStr()}`;

export function closeGoal(): void { open?.layer.close('route'); }

export function openGoal(space: string, id: string, show: Show): void {
  if (!open) {
    const box = el('<div class="modal goal-dialog"></div>');
    const layer = openLayer(box, { full: true, onClose: () => {
      open = null;
      stopForm('open'); stopForm('edit');
      if (location.hash.startsWith('#/goal/')) history.replaceState(null, '', S.returnHash || '#/goals');
    } });
    open = { space, id, show, scroll: true, data: null, tag: '', loading: false, layer, box };
    box.addEventListener('click', onClick);
  } else {
    if (open.id !== id || open.space !== space) { stopForm('edit'); open.data = null; }
    Object.assign(open, { space, id, show, scroll: true });
  }
  if (formGoal('open') !== `${space}/${id}`) newForm(space, id);
  void load();
}

function newForm(space: string, id: string): void {
  startForm('open', { key: `${space}/${id}`, space, goal: id, onDone: g => { if (g) set(g); newForm(space, id); document.getElementById('mark-open')?.focus(); } });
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
  : r.task ? `<span class="src">${g.links.some(l => l.path === r.task!.id) ? 'task' : esc(r.task.project)}</span>` : '');

function recordRow(g: GoalDetail, r: GoalRecord, ro: boolean, hl: Set<string>): string {
  if (open && formGoal('edit') === `${open.space}/${g.id} ${r.id}`) return `<div class="g-rec editing">${formHtml('edit')}</div>`;
  const tap = r.from === 'comment' ? r.own && !ro : true;
  return `<div class="g-rec ${r.kind}${hl.has(r.id) ? ' hl' : ''}" data-record="${esc(r.id)}"><span class="r-mark">${markIcon(r.kind, 20)}</span>
    ${tap ? `<button class="r-text" data-g="record">` : '<div class="r-text">'}${mdInline(r.text, { links: !tap })}${tap ? '</button>' : '</div>'}
    ${r.from === 'task' && !ro ? `<button class="icon-btn r-raise" data-g="raise" title="Make it a result" aria-label="Make it a result">${icon.star(16)}</button>` : ''}
    <span class="r-side">${sourceOf(g, r)}${sourceOf(g, r) ? ' · ' : ''}${esc(dayLabel(r.date))}${r.occurrence ? `, for ${esc(occurrenceLabel(r.occurrence))}` : ''}</span></div>`;
}

const refs = (space: string, list: GoalRef[]): string => list.map(f => `<a href="${esc(goalHref(space, f.id))}">${esc(f.title)}</a>${f.label ? ` · ${esc(f.label)}` : ''}`).join(', ');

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
    const p = l.kind === 'project' ? projectOf(space, l.path) : undefined;
    return p ? `<a href="#/project/${esc(space)}/${esc(p.id)}">${p.inbox ? icon.inbox(13) : hash(p.color, 14)} ${esc(l.title)}</a>`
      : l.kind === 'task' ? `<button class="as-link${l.done ? ' done' : ''}" data-g="task" data-id="${esc(l.path)}">${esc(l.title)}</button>` : `<span class="faint" title="${l.kind === 'missing' ? 'It is not there any more' : 'Deleted project'}">${esc(l.title)}</span>`;
  };
  box.innerHTML = `
    <div class="gd-head"><span class="faint">${esc(g.label ?? 'Not in focus')}${g.carried ? ` · from ${esc(g.carried.label)}` : g.label && !g.focus && !x.show.in ? ' · not in focus now' : ''}</span><span class="grow"></span>
      ${ro ? '' : `<button class="icon-btn" data-g="more" title="More" aria-label="More">${icon.more()}</button>`}<button class="icon-btn" data-g="close" title="Close" aria-label="Close">${icon.close()}</button></div>
    <h2>${mdInline(g.title)}</h2>
    ${g.for.length ? `<div class="g-for">→ ${refs(space, g.for)}</div>` : ''}
    ${g.notes ? `<div class="md g-notes">${md(g.notes)}</div>` : ''}
    ${g.dates ? `<div class="g-line">${beforeStack(g.before, href(`before=${g.dates.from}`))}${markLine(`open ${g.id}`, { ...g.dates, marks: g.marks, href })}</div>` : ''}
    <div class="g-total">${g.total.result ? `${star(15)} ${g.total.result} ` : ''}${g.total.progress ? `${markIcon('progress', 15)} ${g.total.progress} ` : ''}${since ? `since ${esc(since)}` : 'Nothing yet'}</div>
    ${ro ? '' : formHtml('open')}
    <div class="g-history">${g.history.map(h => `<h3>${esc(h.label)}</h3>${h.records.map(r => recordRow(g, r, ro, hl)).join('')}`).join('')}</div>
    <dl class="g-links">
      ${g.links.length || !ro ? `<dt>Linked</dt><dd>${g.links.map(link).join(' · ')}${ro ? '' : ` <button class="quiet-link" data-g="link">${g.links.length ? '+' : 'Link a project or a task…'}</button>`}</dd>` : ''}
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
    newForm(x.space, g.id);
    history.replaceState(null, '', goalHref(x.space, g.id));
  }
  x.show = {};
  set(g);
};
const quiet = (p: Promise<unknown>): void => { p.catch(() => {}); }; // mutate has shown the error

function onClick(e: Event): void {
  const b = (e.target as Element).closest<HTMLElement>('[data-g]'), x = open, g = x?.data;
  if (!b || !x || !g) return;
  const record = () => g.history.flatMap(h => h.records).find(r => r.id === b.closest<HTMLElement>('[data-record]')!.dataset.record)!;
  switch (b.dataset.g) {
    case 'close': x.layer.close(); break;
    case 'task': void openCompleted(x.space, b.dataset.id!); break;
    case 'record': {
      const r = record();
      if (r.from === 'goal') location.hash = goalHref(x.space, r.goal!.id, `at=${enc(r.id.slice(r.id.lastIndexOf('@') + 1))}`);
      else if (r.from === 'task') void openCompleted(x.space, r.task!.id);
      else { startForm('edit', { key: `${x.space}/${g.id} ${r.id}`, space: x.space, goal: g.id, record: r, onDone: n => { if (n) set(n); else draw(); } }); draw(); document.getElementById('mark-edit')?.focus(); }
      break;
    }
    case 'raise': {
      const r = record();
      quiet(mark(x.space, g.id, 'POST', { raise: r.id, kind: 'result' }).then(n => {
        set(n);
        const made = n.history.flatMap(h => h.records).find(y => y.from === 'comment' && y.task?.id === r.task!.id && y.date === r.date);
        toast('Marked as a result', made ? { action: 'Undo', onAction: () => quiet(mark(x.space, g.id, 'DELETE', { record: made.id }).then(set)) } : {});
      }));
      break;
    }
    case 'link': linkPicker(b, x.space, g.links.map(l => l.path), path => quiet(patch({ links: [...g.links.map(l => l.path), path] }))); break;
    case 'add-task': openQuickAdd({ space: x.space, tab: 'task', goal: { id: g.id, title: g.title } }); break;
    case 'more': moreMenu(b, x.space, g); break;
  }
}

function moreMenu(anchor: Element, space: string, g: GoalDetail): void {
  const scales = (spaceOf(space)?.goals ?? []).concat('life').filter(k => k !== g.scale);
  const now = g.scale && periodOf(g.scale, todayStr());
  const period = g.focus && g.period ? g.period : now;
  const inPeriod = g.focus && !g.carried && period;
  const move = (step: number) => quiet((async () => {
    const page = await api<GoalsPage>('GET', `${goalsUrl(space)}?period=${enc(period!)}`);
    const own = page.periods[0]!.goals.filter(c => !c.carried), i = own.findIndex(c => c.id === g.id);
    if (own[i + step]) await focusOps(space, period!, { op: 'focus', goal: g.id, index: i + step });
  })());
  const items: MenuItem[] = [
    { label: 'Edit…', icon: icon.edit(16), onClick: () => void editDialog(space, g) },
    { label: 'Move to another scale…', icon: icon.arrowRight(16), onClick: () => { menu(anchor, scales.map(k => ({ label: SCALE_NAME[k], onClick: () => quiet(focusOps(space, periodOf(k, todayStr()), { op: 'focus', goal: g.id, rescale: true })) }))); } },
    ...(inPeriod ? [{ label: 'Move up', icon: icon.up(16), onClick: () => move(-1) }, { label: 'Move down', icon: icon.down(16), onClick: () => move(1) }] : []),
    ...(inPeriod ? [{ label: 'Remove from focus', icon: icon.close(16), onClick: () => quiet(focusOps(space, period, { op: 'unfocus', goal: g.id }).then(() => {
      toast('Removed from focus: its history stays', { action: 'Undo', onAction: () => quiet(focusOps(space, period, { op: 'focus', goal: g.id })) });
    })) }]
      : period ? [{ label: g.carried ? 'Keep in focus' : 'Put in focus', icon: icon.check(16), onClick: () => quiet(focusOps(space, period, { op: 'focus', goal: g.id })) }] : []),
    '-',
    { label: 'Delete', icon: icon.trash(16), danger: true, onClick: () => quiet((async () => {
      if (!await confirmDialog('Delete goal?', `<b>${esc(g.title)}</b> and its history will be deleted, also from past periods. To stop focusing on it, remove it from focus instead.`)) return;
      await mutate(null, async () => { const r = await api('DELETE', goalUrl(space, g.id)); closeGoal(); return r; });
      toast('Goal deleted');
    })()) },
  ];
  menu(anchor, items);
}

/** Title, notes, what it is for and its links, saved together. */
async function editDialog(space: string, g: GoalDetail): Promise<void> {
  let all: GoalRef[] = [];
  try { all = (await api<GoalsPage>('GET', goalsUrl(space))).all.filter(x => x.id !== g.id); } catch (e) { toast((e as Error).message, { error: true }); return; }
  const st = { for: g.for.map(f => f.id), links: g.links.map(l => ({ path: l.path, title: l.title })) };
  const box = el(`<div class="modal dialog goal-edit"><h2>Edit goal</h2>
    <label class="field"><span>Title</span><input type="text" data-k="title" maxlength="500" value="${esc(g.title)}"></label>
    <div class="field"><span>For</span><div class="chips-row" data-k="for"></div></div>
    <div class="field"><span>Linked: completing them is progress</span><div class="chips-row" data-k="links"></div></div>
    <label class="field"><span>Notes</span><textarea class="inline-input" data-k="notes" rows="4">${esc(g.notes ?? '')}</textarea></label>
    <div class="dialog-foot"><button class="btn secondary" data-k="cancel">Cancel</button><button class="btn primary" data-k="save">Save</button></div></div>`);
  const layer = openLayer(box);
  const q = <T extends HTMLElement>(k: string) => box.querySelector<T>(`[data-k=${k}]`)!;
  const chip = (label: string, i: number, k: string) => `<span class="chip-btn">${esc(label)}<button class="x" data-x="${k}" data-i="${i}" aria-label="Remove ${esc(label)}">${icon.close(12)}</button></span>`;
  const drawChips = () => {
    q('for').innerHTML = st.for.map((id, i) => chip(all.find(x => x.id === id)?.title ?? id, i, 'for')).join('') + (all.length > st.for.length ? '<button class="chip-btn" data-x="add-for">+ Goal</button>' : '');
    q('links').innerHTML = st.links.map((l, i) => chip(l.title, i, 'links')).join('') + '<button class="chip-btn" data-x="add-link">+ Project or task</button>';
  };
  drawChips();
  box.addEventListener('click', e => {
    const b = (e.target as Element).closest<HTMLElement>('[data-x]');
    if (!b) return;
    if (b.dataset.x === 'for') st.for.splice(Number(b.dataset.i), 1);
    else if (b.dataset.x === 'links') st.links.splice(Number(b.dataset.i), 1);
    else if (b.dataset.x === 'add-for') { menu(b, all.filter(x => !st.for.includes(x.id)).map(x => ({ label: x.title, right: esc(x.label ?? ''), onClick: () => { st.for.push(x.id); drawChips(); } }))); return; }
    else { linkPicker(b, space, st.links.map(l => l.path), (path, title) => { st.links.push({ path, title }); drawChips(); }); return; }
    drawChips();
  });
  q('cancel').onclick = () => layer.close();
  q('save').onclick = () => {
    const title = q<HTMLInputElement>('title').value.trim();
    if (!title) { q('title').focus(); return; }
    quiet(patch({ title, for: st.for, links: st.links.map(l => l.path), notes: q<HTMLTextAreaElement>('notes').value.trim() || null }).then(() => layer.close()));
  };
  const title = q<HTMLInputElement>('title');
  title.focus();
  title.setSelectionRange(title.value.length, title.value.length);
}

/** Find a project or a task of the Space to link. */
function linkPicker(anchor: Element, space: string, taken: string[], onPick: (path: string, title: string) => void): void {
  const box = el('<div class="pp"><input placeholder="A project or a task" aria-label="A project or a task"><div class="list"></div></div>');
  const input = box.querySelector('input')!, list = box.querySelector<HTMLElement>('.list')!;
  const projects = S.projects.filter(p => p.space === space && !taken.includes(p.id));
  const tasks = S.tasks.filter(t => t.space === space && !taken.includes(t.id));
  let hits: { path: string; title: string }[] = [];
  const layer = popover(anchor, box, { className: 'pp' });
  const pick = (h: { path: string; title: string }) => { layer.close('pick'); onPick(h.path, h.title); };
  const show = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean), has = (s: string) => words.every(w => s.toLowerCase().includes(w));
    const ps = projects.filter(p => has(p.name)).slice(0, 12), ts = words.length ? tasks.filter(t => has(t.title)).slice(0, 12) : [];
    hits = [...ps.map(p => ({ path: p.id, title: p.name })), ...ts.map(t => ({ path: t.id, title: t.title }))];
    list.innerHTML = [...ps.map(p => `${p.inbox ? icon.inbox(14) : hash(p.color, 14)}<span>${esc(p.name)}</span>`), ...ts.map(t => `${icon.check(14)}<span>${esc(t.title)}</span><span class="right">${esc(projectOf(space, t.projectId)?.name ?? '')}</span>`)]
      .map((html, i) => `<button class="menu-item${i ? '' : ' kbd'}" data-i="${i}">${html}</button>`).join('') || '<div class="menu-label">Nothing found</div>';
    list.querySelectorAll<HTMLElement>('[data-i]').forEach(b => { b.onclick = () => pick(hits[Number(b.dataset.i)]!); });
  };
  input.oninput = show;
  input.onkeydown = e => { if (e.key === 'Enter' && hits[0]) { e.preventDefault(); pick(hits[0]); } };
  show();
  input.focus();
}
