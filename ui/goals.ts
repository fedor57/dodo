// The Goals page: what happened for each goal (docs/product.md, Goals). A dashboard: nothing on it is a field,
// every change is behind a link. A tab per period that has goals, named by the period; one period at a time.
// Loaded when it opens and again after every change. An open goal: goal-detail.ts; the dialogs: goal-edit.ts.
import { S, enc, rerender, spaceOf, todayStr, writable } from './core.ts';
import { api, mutate } from './api.ts';
import { esc, mdInline } from './markup.ts';
import { icon } from './icons.ts';
import { menu, toast, type MenuItem } from './pickers.ts';
import { beforeStack, dayLabel, layoutLines, markIcon, markLine, markWords, rangeLabel } from './goal-marks.ts';
import { goalDialog, notesDialog } from './goal-edit.ts';
import { periodLabel, periodOf, shiftPeriod, type PeriodKind } from '../shared/rhythm.ts';
import type { GoalCard, GoalPeriod, GoalRef, GoalsPage, PlanOp } from '../shared/types.ts';

const SCALE_KEY = 'dodo-goals-scale'; // the scale last looked at: the page opens there again
export const SCALE_NAME: Record<PeriodKind, string> = { week: 'Week', month: 'Month', season: 'Season', year: 'Year', life: 'Life' };

/** The Spaces with goals. */
export const goalSpaces = () => S.spaces.filter(s => s.goals.length);
export const goalHref = (space: string, id: string, query = ''): string => `#/goal/${enc(space)}/${enc(id.slice(id.indexOf('/') + 1))}${query && '?' + query}`;
export const periodHref = (space: string, period: string): string => `#/goals/${enc(space)}?period=${enc(period)}`;

// ---------- the page's data ----------
interface Loaded { key: string; tag: string; data: GoalsPage | null; error: string | null; loading: boolean }
let page: Loaded = { key: '', tag: '', data: null, error: null, loading: false };
const tagNow = () => `${S.stateTag} ${todayStr()}`;

async function load(key: string, url: string): Promise<void> {
  if (page.key !== key) page = { key, tag: '', data: page.data, error: null, loading: false }; // the last period stays until the new one is here
  if (page.loading) return;
  const x = page;
  x.loading = true;
  x.tag = tagNow();
  try { x.data = await api<GoalsPage>('GET', url); x.error = null; } catch (e) { x.data = null; x.error = (e as Error).message; }
  x.loading = false;
  if (page !== x) return;
  if (x.data) localStorage.setItem(SCALE_KEY, x.data.scale);
  rerender();
}

export const goalsUrl = (space: string) => `/api/goals/${enc(space)}`;
export const goalUrl = (space: string, id: string) => `${goalsUrl(space)}/${enc(id)}`;
/** Change the goals in focus in a period. */
export const focusOps = (space: string, period: string, ...ops: PlanOp[]): Promise<GoalPeriod> => mutate(null, () => api<GoalPeriod>('POST', `${goalsUrl(space)}/focus`, { period, ops }));

// ---------- the page ----------
export function viewGoals(params: { space?: string | undefined; period?: string | undefined }): string {
  const sp = spaceOf(params.space ?? '') ?? goalSpaces()[0];
  if (!sp?.goals.length) return '<div class="empty"><div class="big">No goals here</div>A Space has goals when its space.yaml says <code>goals: [week, month, season, year]</code></div>';
  const key = `${sp.id}?${params.period ?? ''}`;
  const query = params.period ? `period=${enc(params.period)}` : `tab=${enc(localStorage.getItem(SCALE_KEY) ?? '')}`;
  if (page.key !== key || (page.tag !== tagNow() && !page.loading)) void load(key, `${goalsUrl(sp.id)}?${query}`);
  const d = page.data;
  if (!d || d.space !== sp.id) return `<div class="empty">${page.error ? esc(page.error) : 'Loading…'}</div>`;

  const ro = !writable(sp.id), p = d.periods[0]!, over = ended(p), life = p.kind === 'life';
  const at = `data-space="${esc(sp.id)}" data-period="${esc(p.period)}"`;
  const step = (to: string, name: string, ic: string) => (life ? '' : `<a class="icon-btn" href="${esc(periodHref(sp.id, to))}" aria-label="${name}" title="${name}: ${esc(periodLabel(to, d.today))}">${ic}</a>`);
  const carried = p.goals.some(g => g.carried);
  return `<div class="goals">
    <nav class="goal-top"><div class="tabs">${d.tabs.map(t => `<a href="${esc(periodHref(sp.id, t.period))}"${t.period === p.period ? ' aria-current="page"' : ''}>${esc(t.label)}&nbsp;<span class="n">(${t.count})</span></a>`).join('')}</div>
      <button class="quiet-link" data-action="goal-periods" ${at}>${d.tabs.length ? 'Other periods…' : 'Choose a period…'}</button></nav>
    <div class="gp-head"><h1>${esc(p.label)}</h1>${p.dates ? `<span class="faint">${esc(rangeLabel(p.dates))}</span>` : ''}<span class="gp-steps">${step(d.previous, 'Previous', icon.left(16))}${step(d.next, 'Next', icon.right(16))}</span><span class="grow"></span>
      ${ro ? '' : `${over ? '' : `<button class="quiet-link" data-action="goal-new" ${at}>Add a goal…</button>`}${life ? '' : `<button class="quiet-link" data-action="goal-notes" ${at}>${p.review ? 'Edit notes…' : 'Add notes…'}</button>`}`}</div>
    ${d.start && !ro ? `<p class="gp-line">It has ended. When you are ready: <a href="${esc(periodHref(sp.id, d.start.period))}">choose the goals for ${esc(d.start.label)}</a></p>` : ''}
    ${carried && !ro && !over ? `<p class="gp-line">Goals from the last time are pale until you keep them. <button class="text-link" data-action="goal-keep-all" ${at}>Keep all</button> <button class="text-link" data-action="goal-done" ${at} title="The goals not kept leave this page; their history stays">Finish choosing</button></p>` : ''}
    ${p.goals.map(g => card(sp.id, p, g, ro)).join('') || `<div class="empty">No goals ${life ? 'in life' : `for ${esc(p.label)}`}</div>`}
    ${p.review ? `<div class="gp-notes"><h2>Notes</h2>${esc(p.review)}</div>` : ''}</div>`;
}

const ended = (p: GoalPeriod): boolean => !!p.dates && p.dates.to < todayStr();

export const goalRefs = (space: string, list: GoalRef[]): string => list.map(f => `<a href="${esc(goalHref(space, f.id))}">${esc(f.title)}</a>${f.label ? ` · ${esc(f.label)}` : ''}`).join(', ');

function card(space: string, p: GoalPeriod, g: GoalCard, ro: boolean): string {
  const past = ended(p), href = (query: string) => esc(goalHref(space, g.id, `${query}${past ? `&in=${enc(p.period)}` : ''}`));
  return `<article class="goal${g.carried ? ' carried' : ''}">
    <div class="g-head"><a class="g-title" href="${esc(goalHref(space, g.id, past ? `in=${enc(p.period)}` : ''))}">${mdInline(g.title, { links: false })}</a>
      ${g.carried ? `<span class="faint">from ${esc(g.carried.label)}</span>${ro || past ? '' : `<button class="text-link" data-action="goal-keep" data-space="${esc(space)}" data-id="${esc(g.id)}" data-period="${esc(p.period)}">Keep</button>`}` : ''}</div>
    ${g.for.length ? `<div class="g-for">→ ${goalRefs(space, g.for)}</div>` : ''}
    ${p.dates ? happened(p, g, href) : ''}${g.after.progress + g.after.result ? `<div class="g-last"><a href="${esc(goalHref(space, g.id))}">${markWords(g.after)} since then</a></div>` : ''}${g.season ? season(space, g) : ''}
    ${g.lastMove ? `<div class="g-last">Last move: ${esc(dayLabel(g.lastMove.date))}, <a href="${esc(goalHref(space, g.lastMove.goal.id))}">${esc(g.lastMove.goal.title)}</a></div>` : ''}</article>`;
}

/** The line of the period and, in words, its results (the last three), else the latest progress. A line only
 * when it has a mark: an empty one says nothing. */
function happened(p: GoalPeriod, g: GoalCard, href: (query: string) => string): string {
  const before = beforeStack(g.before, href(`before=${p.dates!.from}`));
  if (!g.marks.length) return `<div class="g-line">${before}<span class="faint">${g.carried ? 'Not kept yet' : before ? 'Nothing since' : 'Nothing yet'}</span></div>`;
  const results = g.marks.filter(r => r.kind === 'result').slice(-3).reverse();
  return `<div class="g-line">${before}${markLine(`${p.period} ${g.id}`, { ...p.dates!, marks: g.marks, href })}</div>
    <div class="g-said">${(results.length ? results : g.marks.slice(-1)).map(r => `<a href="${href(`at=${enc(r.id)}`)}">${markIcon(r.kind, 16)}<span>${mdInline(r.text, { links: false })}</span><span class="faint">${esc(dayLabel(r.date))}</span></a>`).join('')}</div>`;
}

/** A life goal's marks of the season, by the goal they came from. */
function season(space: string, g: GoalCard): string {
  const x = g.season!;
  const rows = x.groups.map(({ goal, marks }) => {
    const n = { progress: marks.filter(r => r.kind === 'progress').length, result: marks.filter(r => r.kind === 'result').length, from: marks[0]!.date, to: marks.at(-1)!.date };
    return `<div class="g-from">${beforeStack(n, esc(goalHref(space, g.id, `at=${enc(marks.at(-1)!.id)}`)))}${goal ? `<a href="${esc(goalHref(space, goal.id))}">${esc(goal.title)}</a>${goal.label ? `<span class="faint">${esc(goal.label)}</span>` : ''}` : `<span>${mdInline(marks.at(-1)!.text, { links: false })}</span><span class="faint">${esc(dayLabel(marks.at(-1)!.date))}</span>`}</div>`;
  });
  return `<div class="g-season"><div class="faint">${esc(x.label)}${rows.length ? '' : ': nothing yet'}</div>${rows.join('')}
    ${x.quiet.length ? `<div class="g-last">No results yet: ${x.quiet.map(q => `<a href="${esc(goalHref(space, q.id))}">${esc(q.title)}</a>`).join(', ')}</div>` : ''}</div>`;
}

/** The periods a goal can be put in: of each scale in use the current one and the next, then life. */
export function openPeriods(space: string): { kind: PeriodKind; period: string; label: string }[] {
  const today = todayStr();
  return (spaceOf(space)?.goals ?? []).flatMap(kind => [periodOf(kind, today), shiftPeriod(periodOf(kind, today), 1)].map(period => ({ kind, period, label: periodLabel(period, today) })))
    .concat({ kind: 'life', period: 'life', label: SCALE_NAME.life });
}

function periodsMenu(anchor: Element, space: string): void {
  const items: MenuItem[] = [];
  let last: PeriodKind | null = null;
  for (const { kind, period, label } of openPeriods(space)) {
    if (kind !== last) items.push(kind === 'life' ? '-' : { header: SCALE_NAME[kind] });
    last = kind;
    const n = page.data?.tabs.find(t => t.period === period)?.count;
    items.push({ label, right: n ? `(${n})` : period === 'life' ? '' : periodOf(kind, todayStr()) === period ? 'now' : 'next', onClick: () => { location.hash = periodHref(space, period); } });
  }
  menu(anchor, items);
}

/** A click on something of the page (data-action="goal-…"). */
export function goalAction(act: string, a: HTMLElement): void {
  const { space = '', id = '', period = '' } = a.dataset;
  const run = (p: Promise<unknown>) => { p.catch(() => {}); }; // mutate has shown the error
  switch (act) {
    case 'goal-periods': periodsMenu(a, space); break;
    case 'goal-new': goalDialog(space, null, { period }); break;
    case 'goal-notes': notesDialog(space, period, page.data?.periods[0]?.review ?? ''); break;
    case 'goal-keep': run(focusOps(space, period, { op: 'focus', goal: id })); break;
    case 'goal-keep-all': run(focusOps(space, period, { op: 'keep_all' })); break;
    case 'goal-done': run(focusOps(space, period, { op: 'set', planned: true }).then(() => toast('The goals of this period are chosen', { action: 'Undo', onAction: () => run(focusOps(space, period, { op: 'set', planned: null })) }))); break;
  }
}

addEventListener('resize', () => layoutLines());
