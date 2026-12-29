// The dialogs of goals: a goal (new or changed), the notes on a period, and linking: a goal to projects and
// tasks, and from a task or a project to goals. A link is stored in the goal only (docs/storage-format.md);
// a goal in the person's own Space may link to their other Spaces, which do not hear of it.
import { S, goalsOf, projectOf, spaceOf, todayStr, writable } from './core.ts';
import { api, mutate } from './api.ts';
import { esc, hash } from './markup.ts';
import { icon } from './icons.ts';
import { el, menu, openLayer, popover, type Layer } from './pickers.ts';
import { focusOps, goalHref, goalsUrl, goalUrl, openPeriods, periodHref, SCALE_NAME } from './goals.ts';
import { periodLabel } from '../shared/rhythm.ts';
import { refTo, splitRef } from '../shared/ids.ts';
import type { GoalDetail, GoalFields, GoalLinks } from '../shared/types.ts';

/** path: as in a goal's links */
export interface Linked { path: string; title: string }
interface NewGoal { period?: string; links?: Linked[] }
const quiet = (p: Promise<unknown>): void => { p.catch(() => {}); }; // mutate has shown the error

export const chip = (label: string, i: number, k: string): string => chipHtml(esc(label), label, i, k);
export const chipHtml = (html: string, label: string, i: number, k: string): string => `<span class="chip-btn">${html}<button type="button" class="x" data-x="${k}" data-i="${i}" aria-label="Remove ${esc(label)}">${icon.close(12)}</button></span>`;

/** A link's title, with its Space when that is another one. */
const linkLabel = (l: Linked): string => { const { space } = splitRef(l.path); return space ? `${l.title} · ${spaceOf(space)?.name ?? space}` : l.title; };

/** Title, period (of a new one), what it is for, its links and notes, saved together. */
export function goalDialog(space: string, g: GoalDetail | null, { period, links = [], onSave }: NewGoal & { onSave?: (f: GoalFields) => Promise<unknown> } = {}): void {
  const all = goalsOf(space).filter(x => x.id !== g?.id);
  const st = { for: g?.for.map(f => f.id) ?? [], links: g?.links.map(l => ({ path: l.path, title: l.title })) ?? links };
  const periods = openPeriods(space);
  if (period && !periods.some(p => p.period === period)) periods.unshift({ kind: 'life', period, label: periodLabel(period, todayStr()) }); // one further ahead, chosen on the page
  const chosen = period ?? periods[0]!.period;
  const option = (p: typeof periods[number]) => `<option value="${esc(p.period)}"${p.period === chosen ? ' selected' : ''}>${esc(p.period === 'life' ? 'Life, no end' : p.kind === 'life' ? p.label : `${SCALE_NAME[p.kind]}: ${p.label}`)}</option>`;
  const box = el(`<div class="modal dialog goal-edit"><h2>${g ? 'Edit goal' : 'Add a goal'}</h2>
    <label class="field"><span>Goal</span><input type="text" data-k="title" maxlength="500" autocomplete="off" value="${esc(g?.title ?? '')}"></label>
    ${g ? '' : `<div class="g-again" data-k="again"></div><label class="field"><span>Period</span><select data-k="period">${periods.map(option).join('')}</select></label>`}
    <div class="field"><span>For a larger goal</span><div class="chips-row" data-k="for"></div></div>
    <div class="field"><span>Linked projects and tasks: completing them is progress</span><div class="chips-row" data-k="links"></div></div>
    <label class="field"><span>Notes</span><textarea data-k="notes" rows="3" placeholder="How will you know it is met?">${esc(g?.notes ?? '')}</textarea></label>
    <div class="dialog-foot"><button class="btn secondary" data-k="cancel">Cancel</button><button class="btn primary" data-k="save">${g ? 'Save' : 'Add'}</button></div></div>`);
  const layer = openLayer(box);
  const q = <T extends HTMLElement>(k: string) => box.querySelector<T>(`[data-k=${k}]`)!;
  const title = q<HTMLInputElement>('title'), when = () => q<HTMLSelectElement>('period').value;
  const drawChips = () => {
    q('for').innerHTML = st.for.map((id, i) => chip(all.find(x => x.id === id)?.title ?? id, i, 'for')).join('') + (all.length > st.for.length ? '<button class="chip-btn" data-x="add-for">+ Goal</button>' : '<span class="faint">No other goals yet</span>');
    q('links').innerHTML = st.links.map((l, i) => chip(linkLabel(l), i, 'links')).join('') + '<button class="chip-btn" data-x="add-link">+ Project or task</button>';
  };
  drawChips();
  const again = async (id: string) => { const p = when(); await focusOps(space, p, { op: 'focus', goal: id, rescale: true }); layer.close(); location.hash = periodHref(space, p); };
  // A new goal that is there already: take it up again, with its history.
  if (!g) title.addEventListener('input', () => {
    const words = title.value.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = words.length ? all.filter(x => words.every(w => x.title.toLowerCase().includes(w))).slice(0, 4) : [];
    q('again').innerHTML = hits.map(x => `<button class="menu-item" data-x="again" data-id="${esc(x.id)}">${icon.repeat(14)}<span>Take up again: ${esc(x.title)}</span><span class="right">${esc(x.label ?? '')}</span></button>`).join('');
  });
  box.addEventListener('click', e => {
    const b = (e.target as Element).closest<HTMLElement>('[data-x]');
    switch (b?.dataset.x) {
      case 'for': st.for.splice(Number(b.dataset.i), 1); drawChips(); break;
      case 'links': st.links.splice(Number(b.dataset.i), 1); drawChips(); break;
      case 'add-for': menu(b, all.filter(x => !st.for.includes(x.id)).map(x => ({ label: x.title, right: esc(x.label ?? ''), onClick: () => { st.for.push(x.id); drawChips(); } }))); break;
      case 'add-link': linkPicker(b, space, st.links.map(l => l.path), l => { st.links.push(l); drawChips(); }); break;
      case 'again': quiet(again(b.dataset.id!)); break;
    }
  });
  let busy = false;
  const save = async () => {
    const name = title.value.trim();
    if (!name) { title.focus(); return; }
    if (busy) return;
    busy = true;
    try {
      const f = { title: name, for: st.for, links: st.links.map(l => l.path), notes: q<HTMLTextAreaElement>('notes').value.trim() || null };
      if (g) await onSave?.(f);
      else {
        const p = when();
        await mutate(null, () => api<GoalDetail>('POST', goalsUrl(space), { ...f, period: p }));
        if (location.hash.startsWith('#/goals')) location.hash = periodHref(space, p);
      }
      layer.close();
    } finally { busy = false; }
  };
  q('cancel').onclick = () => layer.close();
  q('save').onclick = () => quiet(save());
  title.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); quiet(save()); } };
  title.focus();
  title.setSelectionRange(title.value.length, title.value.length);
}

/** The notes on a period. */
export function notesDialog(space: string, period: string, text: string): void {
  const box = el(`<div class="modal dialog goal-edit"><h2>Notes on ${esc(periodLabel(period, todayStr()))}</h2>
    <div class="field"><textarea rows="6" aria-label="Notes">${esc(text)}</textarea></div>
    <div class="dialog-foot"><button class="btn secondary" data-k="cancel">Cancel</button><button class="btn primary" data-k="save">Save</button></div></div>`);
  const layer = openLayer(box), input = box.querySelector('textarea')!;
  box.querySelector<HTMLElement>('[data-k=cancel]')!.onclick = () => layer.close();
  box.querySelector<HTMLElement>('[data-k=save]')!.onclick = () => quiet(focusOps(space, period, { op: 'set', review: input.value.trim() || null }).then(() => layer.close()));
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

/** Find projects or tasks to link a goal of `space` to: a few of both at once, all of them by typing. Of
 * the person's own Space first, then of their other ones; a goal of a shared Space stays in it. */
export function linkPicker(anchor: Element, space: string, taken: string[], onPick: (l: Linked) => void): void {
  const box = el('<div class="pp link-picker"><input placeholder="Find a project or a task" aria-label="Find a project or a task" autocomplete="off"><div class="list"></div></div>');
  const input = box.querySelector('input')!, list = box.querySelector<HTMLElement>('.list')!;
  const spaces = [spaceOf(space)!, ...(ownSpace(space) ? S.spaces.filter(s => s.id !== space) : [])], several = spaces.length > 1;
  const free = (x: { space: string; id: string }) => !taken.includes(refTo(space, x.space, x.id));
  const projects = S.projects.filter(free);
  const tasks = S.tasks.filter(free).sort((a, b) => Number(!!a.done) - Number(!!b.done) || (b.updated ?? '').localeCompare(a.updated ?? ''));
  let hits: Linked[] = [];
  let layer: Layer;
  const pick = (h: Linked) => { layer.close('pick'); onPick(h); };
  const show = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean), has = (s: string) => words.every(w => s.toLowerCase().includes(w));
    const n = words.length ? 20 : several ? 3 : 6;
    hits = [];
    const add = (x: { space: string; id: string }, title: string) => hits.push({ path: refTo(space, x.space, x.id), title }) - 1;
    const item = (html: string, i: number) => `<button class="menu-item${i ? '' : ' kbd'}" data-i="${i}">${html}</button>`;
    const more = (k: number) => (k > n ? `<div class="faint more">${k - n} more: type to find</div>` : '');
    list.innerHTML = spaces.map(({ id, name }) => {
      const ps = projects.filter(p => p.space === id && has(p.name)), ts = tasks.filter(t => t.space === id && has(t.title) && (words.length || !t.done));
      const label = (kind: string) => `<div class="menu-label">${several ? `${esc(name)}: ${kind.toLowerCase()}` : kind}</div>`;
      return (ps.length ? `${label('Projects')}${ps.slice(0, n).map(p => item(`${p.inbox ? icon.inbox(14) : hash(p.color, 14)}<span>${esc(p.name)}</span>`, add(p, p.name))).join('')}${more(ps.length)}` : '')
        + (ts.length ? `${label('Tasks')}${ts.slice(0, n).map(t => item(`${icon.check(14)}<span>${esc(t.title)}</span><span class="right">${esc(projectOf(id, t.projectId)?.name ?? '')}</span>`, add(t, t.title))).join('')}${more(ts.length)}` : '');
    }).join('') || '<div class="menu-label">Nothing found</div>';
    list.querySelectorAll<HTMLElement>('[data-i]').forEach(b => { b.onclick = () => pick(hits[Number(b.dataset.i)]!); });
  };
  input.oninput = show;
  input.onkeydown = e => { if (e.key === 'Enter' && hits[0]) { e.preventDefault(); pick(hits[0]); } };
  show(); // before it opens: its place depends on its height
  layer = popover(anchor, box, { className: 'pp' });
  input.focus();
}

// ---------- from a task or a project ----------
const ownSpace = (id: string): boolean => spaceOf(id)?.members.length === 1;
/** The Spaces whose goals may link to things in `space`: itself, and the person's own. */
export const goalSpacesOf = (space: string) => S.spaces.filter(s => s.goals.length && (s.id === space || ownSpace(s.id))).sort((a, b) => Number(b.id === space) - Number(a.id === space));
/** A goal as a task or project of some Space sees it: `space` is the goal's. */
export type LinkingGoal = GoalLinks & { space: string };
const goalsFor = (space: string): LinkingGoal[] => goalSpacesOf(space).flatMap(s => goalsOf(s.id).map(g => ({ ...g, space: s.id })));
export const sameGoal = (a: LinkingGoal, b: LinkingGoal): boolean => a.space === b.space && a.id === b.id;
/** Marks a goal that people in `space` do not see. */
export const goalLock = (goal: { space: string }, space: string): string => (goal.space === space ? '' : `<span class="lock" title="Only you see this goal">${icon.lock(11)}</span>`);

/** The goals a task or project is linked to itself, and those it serves through its project or parent. */
export function goalsServed(space: string, path: string) {
  const all = goalsFor(space), ref = (g: LinkingGoal) => refTo(g.space, space, path), own = all.filter(g => g.links.includes(ref(g)));
  return { own, through: all.filter(g => !own.includes(g) && g.links.some(l => ref(g).startsWith(l + '/'))) };
}

/** Link or unlink a task or a project of `space`. */
export function setGoalLink(goal: LinkingGoal, space: string, path: string, on: boolean): Promise<unknown> {
  const ref = refTo(goal.space, space, path);
  const links = (goalsOf(goal.space).find(g => g.id === goal.id)?.links ?? []).filter(l => l !== ref);
  return mutate(null, () => api('PATCH', goalUrl(goal.space, goal.id), { links: on ? [...links, ref] : links }));
}

/** The goals that may link to things in `space`, with those in `chosen` ticked: a tap turns one on or off. */
export function goalMenu(anchor: Element, space: string, chosen: LinkingGoal[], onToggle: (goal: LinkingGoal, on: boolean) => void, onNew?: (goalSpace: string) => void): void {
  const spaces = goalSpacesOf(space).filter(s => writable(s.id));
  const all = goalsFor(space).filter(g => writable(g.space)).toSorted((a, b) => Number(!a.label) - Number(!b.label)); // those in some period first
  menu(anchor, [
    ...(all.length ? [] : [{ header: 'No goals yet' }]),
    ...all.map(g => {
      const on = chosen.some(c => sameGoal(c, g));
      return { label: g.title, ...(g.space === space ? {} : { icon: icon.lock(14) }), right: on ? icon.check(14) : esc(g.label ?? ''), onClick: () => onToggle(g, !on) };
    }),
    ...(onNew && spaces.length ? ['-' as const, ...spaces.map(s => ({ label: spaces.length > 1 ? `New goal in ${s.name}…` : 'New goal…', icon: icon.plus(16), onClick: () => onNew(s.id) }))] : []),
  ]);
}

/** The Goals property of a task's dialog. */
export function goalsProp(space: string, path: string): string {
  const { own, through } = goalsServed(space, path), ro = !goalSpacesOf(space).some(s => writable(s.id));
  if (ro && !own.length && !through.length) return '';
  const link = (g: LinkingGoal) => `${goalLock(g, space)}<a href="${esc(goalHref(g.space, g.id))}">${esc(g.title)}</a>`;
  return `<div class="prop goals-prop"><div class="p-label">Goals</div>${own.map(g => `<div>${link(g)}</div>`).join('')}${through.map(g => `<div>${link(g)} <span class="faint">by its project</span></div>`).join('')}
    ${ro ? '' : `<button class="quiet-link" data-k="goals">${own.length ? 'Change…' : 'Link a goal…'}</button>`}</div>`;
}
