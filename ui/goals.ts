// The Goals page: what happened for each goal, for a review by hand (docs/product.md, Goals). A tab per
// scale in use; the tab's period first and large, the next larger one under it, the others folded. Loaded
// when it opens and again after every change; nothing of it is in the app's state. An open goal: goal-detail.ts.
import { S, enc, rerender, spaceOf, todayStr, writable } from './core.ts';
import { api, mutate } from './api.ts';
import { esc, mdInline } from './markup.ts';
import { icon } from './icons.ts';
import { menu, toast } from './pickers.ts';
import { beforeStack, dayLabel, layoutLines, markLine, rangeLabel } from './goal-marks.ts';
import { formHtml, startForm, stopForm, formGoal } from './goal-form.ts';
import type { GoalCard, GoalDetail, GoalPeriod, GoalRef, GoalsPage, PlanOp } from '../shared/types.ts';

const SCALE_KEY = 'dodo-goals-scale';
const TAB: Record<string, string> = { week: 'Week', month: 'Month', season: 'Season', year: 'Year' };

/** The Spaces with goals. */
export const goalSpaces = () => S.spaces.filter(s => s.goals.length);
export const goalHref = (space: string, id: string, query = ''): string => `#/goal/${enc(space)}/${enc(id.slice(id.indexOf('/') + 1))}${query && '?' + query}`;
const pageHref = (space: string, scale: string, period?: string): string => `#/goals/${enc(space)}?scale=${scale}${period ? `&period=${enc(period)}` : ''}`;

// ---------- the page's data ----------
interface Loaded { key: string; tag: string; data: GoalsPage | null; error: string | null; loading: boolean }
let page: Loaded = { key: '', tag: '', data: null, error: null, loading: false };
const tagNow = () => `${S.stateTag} ${todayStr()}`;

async function load(key: string, url: string): Promise<void> {
  if (page.key !== key) page = { key, tag: '', data: null, error: null, loading: false };
  if (page.loading) return;
  const x = page;
  x.loading = true;
  x.tag = tagNow();
  try { x.data = await api<GoalsPage>('GET', url); x.error = null; } catch (e) { x.error = (e as Error).message; }
  x.loading = false;
  if (page === x) rerender();
}

export const goalsUrl = (space: string) => `/api/goals/${enc(space)}`;
export const goalUrl = (space: string, id: string) => `${goalsUrl(space)}/${enc(id)}`;
/** Change the goals in focus in a period. */
export const focusOps = (space: string, period: string, ...ops: PlanOp[]): Promise<GoalPeriod> => mutate(null, () => api<GoalPeriod>('POST', `${goalsUrl(space)}/focus`, { period, ops }));

// ---------- the page ----------
const add: { key: string; text: string; for: GoalRef[] } = { key: '', text: '', for: [] };
const reviews = new Map<string, string>(); // notes being written, by "<space>/<period>"

export function viewGoals(params: { space?: string | undefined; scale?: string | undefined; period?: string | undefined }): string {
  const sp = spaceOf(params.space ?? '') ?? goalSpaces()[0];
  if (!sp?.goals.length) return '<div class="empty"><div class="big">No goals here</div>A Space has goals when its space.yaml says <code>goals: [week, month, season, year]</code></div>';
  let saved = localStorage.getItem(SCALE_KEY) ?? '';
  const scale = sp.goals.find(k => k === params.scale) ?? sp.goals.find(k => k === saved) ?? sp.goals[0]!;
  if (scale !== saved) localStorage.setItem(SCALE_KEY, saved = scale);
  const query = params.period ? `period=${enc(params.period)}` : `scale=${scale}`, key = `${sp.id}?${query}`;
  if (page.key !== key || (page.tag !== tagNow() && !page.loading)) void load(key, `${goalsUrl(sp.id)}?${query}`);
  if (add.key !== key) Object.assign(add, { key, text: '', for: [] });

  const d = page.data;
  const tabs = `<div class="goal-top"><div class="tabs" role="tablist">${sp.goals.map(k => `<button role="tab" aria-selected="${k === scale}" data-action="goal-tab" data-href="${esc(pageHref(sp.id, k))}">${TAB[k]}</button>`).join('')}</div><span class="grow"></span>
    ${d ? `${d.when === 'current' ? '' : `<a class="quiet-link" href="${esc(pageHref(sp.id, scale))}">Now</a>`}
    <a class="icon-btn" href="${esc(pageHref(sp.id, scale, d.previous))}" aria-label="Previous ${scale}" title="Previous ${scale}">${icon.left(18)}</a><a class="icon-btn" href="${esc(pageHref(sp.id, scale, d.next))}" aria-label="Next ${scale}" title="Next ${scale}">${icon.right(18)}</a>` : ''}</div>`;
  if (!d) return `${tabs}<div class="empty">${page.error ? esc(page.error) : 'Loading…'}</div>`;

  const ro = !writable(sp.id);
  const [main, ...larger] = d.periods;
  const above = larger.filter(p => p.kind !== 'life' && p.goals.length);
  return `<div class="goals">${tabs}
    <section class="gperiod main">${periodHead(sp.id, main!, 'h1', ro)}
      ${main!.goals.map(g => card(sp.id, main!, g, ro)).join('')}
      ${ro || ended(main!) ? (main!.goals.length ? '' : '<div class="empty">No goals in this period</div>') : addField(sp.id, d)}
      ${notes(sp.id, main!, ro)}</section>
    ${above.slice(0, 1).map(p => `<section class="gperiod">${periodHead(sp.id, p, 'h2', ro)}${p.goals.map(g => card(sp.id, p, g, ro)).join('')}</section>`).join('')}
    ${above.slice(1).map(p => `<details class="gfold" id="goals-${esc(p.kind)}"><summary>${icon.chevron(14)}<b>${esc(p.label)}</b><span class="titles">${p.goals.map(g => esc(g.title)).join(' · ')}</span></summary>
      ${buttons(sp.id, p, ro) ? `<div class="gp-head">${buttons(sp.id, p, ro)}</div>` : ''}${p.goals.map(g => card(sp.id, p, g, ro)).join('')}</details>`).join('')}</div>`;
}

const ended = (p: GoalPeriod): boolean => !!p.dates && p.dates.to < todayStr();
/** While there are carried goals: keep them all, or finish choosing. */
const buttons = (space: string, p: GoalPeriod, ro: boolean): string => (ro || ended(p) || !p.goals.some(g => g.carried) ? ''
  : `<button class="quiet-link" data-action="goal-keep-all" data-space="${esc(space)}" data-period="${esc(p.period)}">Keep all</button>
     <button class="quiet-link" data-action="goal-done" data-space="${esc(space)}" data-period="${esc(p.period)}" title="The goals not kept leave this page; their history stays">Done</button>`);
const periodHead = (space: string, p: GoalPeriod, h: 'h1' | 'h2', ro: boolean): string =>
  `<div class="gp-head"><${h}>${esc(p.label)}</${h}>${h === 'h1' && p.dates ? `<span class="faint">${esc(rangeLabel(p.dates))}</span>` : ''}<span class="grow"></span>${buttons(space, p, ro)}</div>`;

const forLine = (space: string, list: GoalRef[]): string => (list.length
  ? `<div class="g-for">→ ${list.map(f => `<a href="${esc(goalHref(space, f.id))}">${esc(f.title)}</a>${f.label ? ` · ${esc(f.label)}` : ''}`).join(', ')}</div>` : '');

function card(space: string, p: GoalPeriod, g: GoalCard, ro: boolean): string {
  const past = ended(p), href = (query: string) => esc(goalHref(space, g.id, `${query}${past ? `&in=${enc(p.period)}` : ''}`));
  const at = `data-space="${esc(space)}" data-id="${esc(g.id)}" data-period="${esc(p.period)}"`;
  return `<article class="goal${g.carried ? ' carried' : ''}">
    <div class="g-head"><a class="g-title" href="${esc(goalHref(space, g.id, past ? `in=${enc(p.period)}` : ''))}">${mdInline(g.title, { links: false })}</a>
      ${g.carried ? `<span class="faint">from ${esc(g.carried.label)}</span>${ro || past ? '' : `<button class="quiet-link keep" data-action="goal-keep" ${at}>Keep</button>`}` : ''}
      ${ro ? '' : `<button class="icon-btn g-star" data-action="goal-mark" ${at} aria-label="What happened?" title="What happened?">${icon.star(20)}</button>`}</div>
    ${forLine(space, g.for)}
    ${p.dates ? `<div class="g-line">${beforeStack(g.before, href(`before=${p.dates.from}`))}${markLine(`${p.period} ${g.id}`, { ...p.dates, marks: g.marks, href })}</div>` : ''}
    ${g.lastMove ? `<div class="g-last">Last move: ${esc(dayLabel(g.lastMove.date))}, <a href="${esc(goalHref(space, g.lastMove.goal.id))}">${esc(g.lastMove.goal.title)}</a></div>` : ''}
    ${formGoal('card') === `${space}/${g.id} ${p.period}` ? formHtml('card') : ''}</article>`;
}

function addField(space: string, d: GoalsPage): string {
  const larger = d.periods.slice(1).flatMap(p => p.goals);
  return `<div class="goal-add"><div class="ga-row"><input id="goal-new" value="${esc(add.text)}" placeholder="Add a goal" autocomplete="off" enterkeyhint="done" maxlength="500" aria-label="Add a goal">
      ${larger.length ? `<button class="quiet-link" data-action="goal-new-for" data-space="${esc(space)}">For…</button>` : ''}</div>
    ${add.for.length ? `<div class="g-for">→ ${add.for.map(f => `${esc(f.title)}${f.label ? ` · ${esc(f.label)}` : ''}`).join(', ')}</div>` : ''}
    <div class="ga-found" id="goal-found">${found(space, d)}</div></div>`;
}
/** Earlier goals of the scale that match what is typed, to take one up again. */
function found(space: string, d: GoalsPage): string {
  const words = add.text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  return d.earlier.filter(g => words.every(w => g.title.toLowerCase().includes(w))).slice(0, 5)
    .map(g => `<button class="menu-item" data-action="goal-keep" data-space="${esc(space)}" data-id="${esc(g.id)}" data-period="${esc(d.periods[0]!.period)}">${icon.repeat(14)}<span>${esc(g.title)}</span><span class="right">${esc(g.label ?? '')}</span></button>`).join('');
}

function notes(space: string, p: GoalPeriod, ro: boolean): string {
  const key = `${space}/${p.period}`, text = reviews.get(key) ?? p.review ?? '';
  if (ro) return text ? `<div class="goal-notes">${esc(text)}</div>` : '';
  return `<textarea class="goal-notes" id="goal-review" data-key="${esc(key)}" rows="1" placeholder="Notes on this period" aria-label="Notes on this period">${esc(text)}</textarea>`;
}

async function saveReview(key: string): Promise<void> {
  const text = reviews.get(key), i = key.indexOf('/'), space = key.slice(0, i), period = key.slice(i + 1);
  if (text === undefined) return;
  const old = page.data?.periods[0]?.period === period ? page.data.periods[0].review ?? '' : null;
  if (old === text.trim()) { reviews.delete(key); return; }
  await focusOps(space, period, { op: 'set', review: text.trim() || null }); // on an error the draft stays
  if (reviews.get(key) === text) reviews.delete(key);
}

async function createGoal(space: string, d: GoalsPage): Promise<void> {
  const title = add.text.trim(), period = d.periods[0]!.period;
  if (!title) return;
  const again = d.earlier.find(g => g.title.toLowerCase() === title.toLowerCase());
  const kept = { text: add.text, for: add.for };
  Object.assign(add, { text: '', for: [] });
  try {
    if (again) await focusOps(space, period, { op: 'focus', goal: again.id });
    else await mutate(null, () => api<GoalDetail>('POST', goalsUrl(space), { title, period, ...(kept.for.length ? { for: kept.for.map(f => f.id) } : {}) }));
  } catch { Object.assign(add, kept); rerender(); }
}

/** A click on something of the page (data-action="goal-…"). */
export function goalAction(act: string, a: HTMLElement): void {
  const { space = '', id = '', period = '' } = a.dataset;
  const run = (p: Promise<unknown>) => { p.catch(() => {}); }; // mutate has shown the error
  switch (act) {
    case 'goal-tab': location.hash = a.dataset.href!; break;
    case 'goal-keep': if (add.text) add.text = ''; run(focusOps(space, period, { op: 'focus', goal: id })); break;
    case 'goal-keep-all': run(focusOps(space, period, { op: 'keep_all' })); break;
    case 'goal-done': run(focusOps(space, period, { op: 'set', planned: true }).then(() => toast('The goals of this period are chosen', { action: 'Undo', onAction: () => run(focusOps(space, period, { op: 'set', planned: null })) }))); break;
    case 'goal-mark': {
      const key = `${space}/${id} ${period}`;
      if (formGoal('card') === key) { stopForm('card'); rerender(); break; }
      const p = page.data?.periods.find(x => x.period === period);
      startForm('card', { key, space, goal: id, at: p?.dates && ended(p) ? p.dates.to : null, onDone: () => { stopForm('card'); } });
      rerender();
      document.getElementById('mark-card')?.focus();
      break;
    }
    case 'goal-new-for': {
      const all = page.data?.periods.slice(1) ?? [];
      menu(a, all.filter(p => p.goals.length).flatMap(p => [{ header: p.label }, ...p.goals.map(g => ({
        label: g.title, right: add.for.some(f => f.id === g.id) ? icon.check(14) : '',
        onClick: () => { add.for = add.for.some(f => f.id === g.id) ? add.for.filter(f => f.id !== g.id) : [...add.for, { id: g.id, title: g.title, period: p.period, label: p.label }]; rerender(); document.getElementById('goal-new')?.focus(); },
      }))]));
      break;
    }
  }
}

document.addEventListener('input', e => {
  const t = e.target as HTMLInputElement;
  if (t.id === 'goal-new') { add.text = t.value; const d = page.data, el = document.getElementById('goal-found'); if (d && el) el.innerHTML = found(d.space, d); }
  if (t.id === 'goal-review') reviews.set(t.dataset.key!, t.value);
});
document.addEventListener('focusout', e => { const t = e.target as HTMLElement; if (t.id === 'goal-review') saveReview(t.dataset.key!).catch(() => {}); });
document.addEventListener('keydown', e => {
  if ((e.target as HTMLElement).id === 'goal-new' && e.key === 'Enter' && !e.isComposing && page.data) { e.preventDefault(); void createGoal(page.data.space, page.data); }
});
document.addEventListener('toggle', e => { if ((e.target as HTMLElement).classList?.contains('gfold')) layoutLines(); }, true);
addEventListener('resize', () => layoutLines());
