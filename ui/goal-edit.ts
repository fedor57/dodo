// The dialogs of goals: a goal (new or changed), the notes on a period, and linking: a goal to projects,
// tasks and calendar events, and from one of those to goals. A link is stored in the goal only (docs/storage-format.md);
// a goal in the person's own Space may link to their other Spaces, which do not hear of it.
import { S, goalsOf, projectOf, spaceOf, todayStr, writable } from './core.ts';
import { api, mutate } from './api.ts';
import { esc, hash } from './markup.ts';
import { icon } from './icons.ts';
import { el, menu, openLayer, popover, type Layer } from './pickers.ts';
import { focusOps, goalHref, goalsUrl, goalUrl, openPeriods, periodHref, SCALE_NAME } from './goals.ts';
import { dayLabel } from './goal-marks.ts';
import { nextStart } from '../shared/recur.ts';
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

/** Title, vision, period (of a new one), what it is for and its links, saved together. */
export function goalDialog(space: string, g: GoalDetail | null, { period, links = [], onSave, focus = 'title' }: NewGoal & { onSave?: (f: GoalFields) => Promise<unknown>; focus?: 'title' | 'vision' } = {}): void {
  const all = goalsOf(space).filter(x => x.id !== g?.id);
  const st = { for: g?.for.map(f => f.id) ?? [], links: g?.links.map(l => ({ path: l.path, title: l.title })) ?? links };
  const periods = openPeriods(space);
  if (period && !periods.some(p => p.period === period)) periods.unshift({ kind: 'life', period, label: periodLabel(period, todayStr()) }); // one further ahead, chosen on the page
  const chosen = period ?? periods[0]!.period;
  const option = (p: typeof periods[number]) => `<option value="${esc(p.period)}"${p.period === chosen ? ' selected' : ''}>${esc(p.period === 'life' ? 'Life, no end' : p.kind === 'life' ? p.label : `${SCALE_NAME[p.kind]}: ${p.label}`)}</option>`;
  const box = el(`<div class="modal dialog goal-edit"><h2>${g ? 'Edit goal' : 'Add a goal'}</h2>
    <label class="field"><span>Goal</span><input type="text" data-k="title" maxlength="500" autocomplete="off" value="${esc(g?.title ?? '')}"></label>
    <label class="field"><span>Vision</span><textarea data-k="vision" rows="3" placeholder="What does it look like when it's so?">${esc(g?.vision ?? '')}</textarea></label>
    ${g ? '' : `<div class="g-again" data-k="again"></div><label class="field"><span>Period</span><select data-k="period">${periods.map(option).join('')}</select></label>`}
    <div class="field"><span>For a larger goal</span><div class="chips-row" data-k="for"></div></div>
    <div class="field"><span>Linked projects, tasks and events: completing them is progress</span><div class="chips-row" data-k="links"></div></div>
    <div class="dialog-foot"><button class="btn secondary" data-k="cancel">Cancel</button><button class="btn primary" data-k="save">${g ? 'Save' : 'Add'}</button></div></div>`);
  const layer = openLayer(box);
  const q = <T extends HTMLElement>(k: string) => box.querySelector<T>(`[data-k=${k}]`)!;
  const title = q<HTMLInputElement>('title'), when = () => q<HTMLSelectElement>('period').value;
  const drawChips = () => {
    q('for').innerHTML = st.for.map((id, i) => chip(all.find(x => x.id === id)?.title ?? id, i, 'for')).join('') + (all.length > st.for.length ? '<button class="chip-btn" data-x="add-for">+ Goal</button>' : '<span class="faint">No other goals yet</span>');
    q('links').innerHTML = st.links.map((l, i) => chip(linkLabel(l), i, 'links')).join('') + linkButtons(space, 'chip-btn', 'data-x="add-link"');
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
      const f = { title: name, for: st.for, links: st.links.map(l => l.path), vision: q<HTMLTextAreaElement>('vision').value.trim() || null };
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
  const first = focus === 'vision' ? q<HTMLTextAreaElement>('vision') : title;
  first.focus();
  first.setSelectionRange(first.value.length, first.value.length);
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

const LINK_KINDS = [['project', 'Project'], ['task', 'Task'], ['event', 'Event']] as const;
export type LinkKind = typeof LINK_KINDS[number][0];
/** The Spaces a goal of `space` may link to: its own first, then the person's other ones; a goal of a shared Space stays in it. */
const linkSpaces = (space: string) => [spaceOf(space)!, ...(ownSpace(space) ? S.spaces.filter(s => s.id !== space) : [])];
/** A button for each kind of thing a goal can link to; events only where there is a calendar. */
export const linkButtons = (space: string, cls: string, attr: string): string => LINK_KINDS.filter(([k]) => k !== 'event' || linkSpaces(space).some(s => s.events.length))
  .map(([k, label]) => `<button type="button" class="${cls}" ${attr} data-kind="${k}">+ ${label}</button>`).join(' ');

/** Find a project, a task or a calendar event to link a goal of `space` to: a few at once, all of them by typing. */
export function linkPicker(anchor: HTMLElement, space: string, taken: string[], onPick: (l: Linked) => void): void {
  const kind = anchor.dataset.kind as LinkKind, find = `Find ${kind === 'event' ? 'an' : 'a'} ${kind}`;
  const box = el(`<div class="pp link-picker"><input placeholder="${find}" aria-label="${find}" autocomplete="off"><div class="list"></div></div>`);
  const input = box.querySelector('input')!, list = box.querySelector<HTMLElement>('.list')!;
  const spaces = linkSpaces(space), several = spaces.length > 1, today = todayStr();
  interface Row extends Linked { icon: string; right: string; /** found only by typing */ rest?: boolean }
  const rowsOf = (id: string): Row[] => {
    const row = (path: string, title: string, icon: string, right = '', rest = false): Row => ({ path: refTo(space, id, path), title, icon, right, rest });
    if (kind === 'project') return S.projects.filter(p => p.space === id).map(p => row(p.id, p.name, p.inbox ? icon.inbox(14) : hash(p.color, 14)));
    if (kind === 'task') return S.tasks.filter(t => t.space === id).sort((a, b) => Number(!!a.done) - Number(!!b.done) || (b.updated ?? '').localeCompare(a.updated ?? ''))
      .map(t => row(t.id, t.title, icon.check(14), esc(projectOf(id, t.projectId)?.name ?? ''), !!t.done));
    // Events: what comes next first, then what has been, the latest first.
    return spaceOf(id)!.events.map(e => { const first = e.start.slice(0, 10), next = nextStart(e.repeat, first, today, e.except); return { e, next, day: next ?? first }; })
      .sort((a, b) => Number(!a.next) - Number(!b.next) || (a.next ? a.day.localeCompare(b.day) : b.day.localeCompare(a.day)))
      .map(({ e, day }) => row(e.path, e.title, icon.calendar(14), `${e.repeat ? `${icon.repeat(12)} ` : ''}${esc(dayLabel(day))}`));
  };
  const groups = spaces.map(s => ({ name: s.name, rows: rowsOf(s.id).filter(r => !taken.includes(r.path)) }));
  let hits: Row[] = [];
  let layer: Layer;
  const pick = (h: Row) => { layer.close('pick'); onPick({ path: h.path, title: h.title }); };
  const show = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    const n = words.length ? 20 : several ? 5 : 10;
    hits = [];
    list.innerHTML = groups.map(({ name, rows }) => {
      const found = rows.filter(r => (words.length || !r.rest) && words.every(w => r.title.toLowerCase().includes(w)));
      if (!found.length) return '';
      return `${several ? `<div class="menu-label">${esc(name)}</div>` : ''}${found.slice(0, n).map(r => { const i = hits.push(r) - 1; return `<button class="menu-item${i ? '' : ' kbd'}" data-i="${i}">${r.icon}<span>${esc(r.title)}</span><span class="right">${r.right}</span></button>`; }).join('')}${found.length > n ? `<div class="faint more">${found.length - n} more: type to find</div>` : ''}`;
    }).join('') || '<div class="menu-label">Nothing found</div>';
    list.querySelectorAll<HTMLElement>('[data-i]').forEach(b => { b.onclick = () => pick(hits[Number(b.dataset.i)]!); });
  };
  input.oninput = show;
  input.onkeydown = e => { if (e.key === 'Enter' && hits[0]) { e.preventDefault(); pick(hits[0]); } };
  show(); // before it opens: its place depends on its height
  layer = popover(anchor, box, { className: 'pp' });
  input.focus();
}

// ---------- from a task, a project or an event ----------
const ownSpace = (id: string): boolean => spaceOf(id)?.members.length === 1;
/** The Spaces whose goals may link to things in `space`: itself, and the person's own. */
export const goalSpacesOf = (space: string) => S.spaces.filter(s => s.goals.length && (s.id === space || ownSpace(s.id))).sort((a, b) => Number(b.id === space) - Number(a.id === space));
/** A goal as a task, project or event of some Space sees it: `space` is the goal's. */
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

/** Link or unlink a task, a project or an event of `space`. */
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

/** The Goals field of a dialog that is saved as a whole (a project, an event), and its part in the saving. path: of one that exists. */
export const goalsField = (space: string, label: string): string => (goalSpacesOf(space).length ? `<div class="field"><span>${label}</span><div class="chips-row" data-r="goals"></div></div>` : '');
export function goalsFieldOf(box: HTMLElement, space: string, path?: string): { save: (path: string) => Promise<void> } {
  const linked = path ? goalsServed(space, path).own : [], chosen = [...linked];
  const chips = box.querySelector<HTMLElement>('[data-r=goals]');
  const draw = () => {
    if (!chips) return;
    chips.innerHTML = chosen.map((g, i) => chipHtml(goalLock(g, space) + esc(g.title), g.title, i, 'goal')).join('') + '<button type="button" class="chip-btn" data-x="add">+ Goal</button>';
    chips.querySelectorAll<HTMLElement>('[data-x=goal]').forEach(b => { b.onclick = () => { chosen.splice(Number(b.dataset.i), 1); draw(); }; });
    chips.querySelector<HTMLElement>('[data-x=add]')!.onclick = e => goalMenu(e.currentTarget as Element, space, chosen, (goal, on) => { if (on) chosen.push(goal); else chosen.splice(chosen.findIndex(g => sameGoal(g, goal)), 1); draw(); });
  };
  draw();
  const has = (list: LinkingGoal[], g: LinkingGoal) => list.some(x => sameGoal(x, g));
  return { save: async at => {
    for (const g of linked) if (!has(chosen, g)) await setGoalLink(g, space, at, false);
    for (const g of chosen) if (!has(linked, g)) await setGoalLink(g, space, at, true);
  } };
}

/** The Goals property of a task's dialog. */
export function goalsProp(space: string, path: string): string {
  const { own, through } = goalsServed(space, path), ro = !goalSpacesOf(space).some(s => writable(s.id));
  if (ro && !own.length && !through.length) return '';
  const link = (g: LinkingGoal) => `${goalLock(g, space)}<a href="${esc(goalHref(g.space, g.id))}">${esc(g.title)}</a>`;
  return `<div class="prop goals-prop"><div class="p-label">Goals</div>${own.map(g => `<div>${link(g)}</div>`).join('')}${through.map(g => `<div>${link(g)} <span class="faint">by its project</span></div>`).join('')}
    ${ro ? '' : `<button class="quiet-link" data-k="goals">${own.length ? 'Change…' : 'Link a goal…'}</button>`}</div>`;
}
