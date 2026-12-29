// The main views: task rows and the task lists (Upcoming, project, search, problems).
import {
  S, enc, splitKey, tkey, childrenOf, openTasks, projectOf, sectionOf, spaceOf, writable,
  multiSpace, filterTasks, todayStr, dateTone, fmtDate, dayDiff, memberName, named, saveCollapsed, rerender, problemCount,
} from './core.ts';
import { api, mutate } from './api.ts';
import { esc, hash, mdInline, firstLine, sizeBadge } from './markup.ts';
import { icon } from './icons.ts';
import { projectItem } from './sidebar.ts';
import { completedBlock } from './completed.ts';
import { byOrder, byUrgency } from '../shared/model.ts';
import { ymd, fromYmd, addDays, WD_LONG, MON_SHORT } from '../shared/dates.ts';
import { datePicker, toast } from './pickers.ts';
import type { Dated } from './core.ts';
import type { Task, Ymd } from '../shared/types.ts';

// showSize: the t-shirt size badge. Only where a person compares itemized work in one list (a
// project, a section, the sub-tasks of a task); not in Today, Upcoming, Review or search, which
// answer "what is due".
export interface RowOptions { showProject?: boolean; depth?: number; drag?: boolean; showDate?: boolean; showSize?: boolean }


// ---------- task row ----------
export function taskRow(t: Task, { showProject = false, depth = 0, drag = false, showDate = true, showSize = false }: RowOptions = {}): string {
  const kids = S.tasks.filter(x => x.space === t.space && x.parentId === t.id);
  const kidsOpen = kids.filter(x => !x.done).length;
  const p = projectOf(t.space, t.projectId);
  const sec = t.sectionId && sectionOf(t.space, t.sectionId);
  const meta = [];
  // First in the line, so a list of sized items reads as a column. `effort` (one go) wins when both are set.
  if (showSize && t.size && !t.effort) meta.push(sizeBadge(t.size));
  if (t.due && showDate) {
    const d = t.due.date;
    meta.push(`<span class="chip d-${dateTone(d.slice(0, 10))}">${icon.calendar(12)}${esc(fmtDate(d))}${t.due.recurring ? icon.repeat(12) : ''}</span>`);
  } else if (t.due?.recurring || (t.due && t.due.date.length > 10)) {
    meta.push(`<span class="chip d-${dateTone(t.due.date.slice(0, 10))}">${t.due.date.length > 10 ? icon.clock(12) + esc(t.due.date.slice(11, 16)) : ''}${t.due.recurring ? icon.repeat(12) : ''}</span>`);
  }
  if (t.deadline) meta.push(`<span class="chip d-${dateTone(t.deadline) === 'overdue' ? 'overdue' : 'later'}" title="Deadline">${icon.target(12)}${esc(fmtDate(t.deadline))}</span>`);
  if (t.until) meta.push(`<span class="chip d-${dateTone(t.until) === 'overdue' ? 'overdue' : 'later'}" title="Planned until">${icon.repeat(12)}until ${esc(fmtDate(t.until))}</span>`);
  if (kids.length) meta.push(`<span class="chip">${icon.subtasks(12)}${kids.length - kidsOpen}/${kids.length}</span>`);
  if (t.comments?.length) meta.push(`<span class="chip">${icon.comment(12)}${t.comments.length}</span>`);
  const who = named(t).map(e => memberName(t.space, e));
  if ((spaceOf(t.space)?.members.length ?? 0) > 1) { // shared Space: who it concerns; "who?" while not decided
    if (who.length) meta.push(`<span class="chip" title="${esc(who.join(', '))}">${icon.person(12)}${esc(who.length > 2 ? `${who[0]} +${who.length - 1}` : who.join(', '))}</span>`);
    else if (t.who === 'all') meta.push(`<span class="chip" title="Everyone">${icon.person(12)}All</span>`);
    else if (!t.done) meta.push(`<span class="chip faint" title="Who it concerns is not decided yet">${icon.person(12)}who?</span>`);
  }
  if (showProject && p) meta.push(`<span class="proj">${esc(p.name)}${sec ? ' / ' + esc(sec.name) : ''}${multiSpace() ? ` <span class="faint">· ${esc(spaceOf(t.space)?.name)}</span>` : ''} ${p.inbox ? icon.inbox(12) : hash(p.color, 12)}</span>`);
  const ro = !writable(t.space);
  return `<li class="task${t.done ? ' done' : ''}" data-key="${esc(tkey(t))}" style="--depth:${depth}" ${drag && !ro ? 'draggable="true"' : ''}>
    <button class="check pr${t.priority || 4}" data-action="complete" aria-label="${t.done ? 'Done (reopen)' : 'Complete'}" ${ro ? 'disabled' : ''}><span class="ring">${icon.check(10)}</span></button>
    <div class="t-body" data-action="open">
      <div class="t-title">${mdInline(t.title)}</div>
      ${t.description ? `<div class="t-desc">${esc(firstLine(t.description))}</div>` : ''}
      ${meta.length ? `<div class="t-meta">${meta.join('')}</div>` : ''}
    </div>
    ${ro ? '' : `<div class="t-actions">
      <button class="icon-btn" data-action="edit" title="Edit">${icon.edit(16)}</button>
      <button class="icon-btn" data-action="schedule" title="Date">${icon.calendar(16)}</button>
      <button class="icon-btn" data-action="task-menu" title="More">${icon.more(16)}</button></div>`}
  </li>`;
}

// Tasks with their open subtasks, depth-first.
function withSubtasks(list: Task[], depth = 0, opts: RowOptions = {}): string {
  let html = '';
  for (const t of list) {
    S.listKeys.push(tkey(t));
    html += taskRow(t, { ...opts, depth });
    const kids = childrenOf(t).filter(x => !x.done);
    if (kids.length) html += withSubtasks(kids, depth + 1, { ...opts, drag: false });
  }
  return html;
}

const addRow = (attrs: string, label = 'Add task') => `<button class="add-row" data-action="quick-add" ${attrs}><span class="plus">${icon.plus(16)}</span>${label}</button>`;

export function group(key: string, title: string, body: string, { action = '', count = '', collapsible = true }: { action?: string; count?: number | string; collapsible?: boolean } = {}): string {
  const collapsed = S.collapsed[key];
  return `<section class="group">
    <div class="group-head">${collapsible ? `<button class="chev${collapsed ? ' collapsed' : ''}" data-action="toggle" data-key="${esc(key)}">${icon.chevron(16)}</button>` : ''}
      <span class="title">${title} ${count !== '' ? `<span class="count">${count}</span>` : ''}</span>${action}</div>
    ${collapsed ? '' : body}</section>`;
}

const sortDay = (a: Dated, b: Dated) => (a.due.date.length > 10 ? a.due.date.slice(11) : '99') .localeCompare(b.due.date.length > 10 ? b.due.date.slice(11) : '99') || a.priority - b.priority || fileName(a).localeCompare(fileName(b));
// Last tie-break within a day: the file name, as in byUrgency.
const fileName = (t: Task): string => t.id.slice(t.id.lastIndexOf('/') + 1);
// Typed so that a Dated task always has a day.
const dueDay = ((t: Task) => t.due?.date.slice(0, 10)) as { (t: Dated): Ymd; (t: Task): Ymd | undefined };

function filterChips() {
  const shared = S.spaces.filter(s => s.members.length > 1);
  if (!multiSpace() && !shared.length) return '';
  const chips = [['all', 'All']];
  if (shared.length) chips.push(['mine', 'Mine']);
  if (multiSpace()) for (const s of S.spaces) chips.push(['space:' + s.id, s.name]);
  const people = new Map();
  const me = S.user?.email;
  for (const s of shared) for (const m of s.members) if (m.email !== me) people.set(m.email, m.name);
  for (const [email, name] of people) chips.push(['person:' + email, name]);
  return `<div class="chips-row">${chips.map(([k, l]) => `<button class="filter-chip${S.filter === k ? ' on' : ''}" data-action="filter" data-filter="${esc(k)}">${esc(l)}</button>`).join('')}</div>`;
}

// ---------- views ----------
function withRows(list: Task[], opts: RowOptions): string { return list.map(t => { S.listKeys.push(tkey(t)); return taskRow(t, opts); }).join(''); }

/** Upcoming: the dated to-dos, by day from today on (no empty days; to date something new, use Add
 * task and its date picker). Overdue ones are in Review: one line points there. */
export function viewUpcoming() {
  const t0 = todayStr();
  const open = filterTasks(openTasks()).filter((t): t is Dated => !!t.due);
  const over = open.filter(t => dueDay(t) < t0).length;
  const days = [...new Set(open.map(t => dueDay(t)))].filter(d => d >= t0).sort();
  let html = `<div class="view-head"><h1>Upcoming</h1></div>${filterChips()}`;
  if (over) html += `<a class="review-link" href="#/review">${icon.warn(14)} ${over} overdue: see Review</a>`;
  for (const s of days) {
    const d = fromYmd(s);
    const list = open.filter(t => dueDay(t) === s).sort(sortDay);
    const diff = dayDiff(s);
    const label = `${d.getDate()} ${MON_SHORT[d.getMonth()]} · ${diff === 0 ? 'Today · ' : diff === 1 ? 'Tomorrow · ' : ''}${WD_LONG[d.getDay()]}`;
    html += `<div id="day-${s}">` + group('g:day', label, `<ul class="tasks">${withRows(list, { showProject: true, showDate: false })}</ul>`, { collapsible: false }) + '</div>';
  }
  if (!days.length) html += `<div class="empty"><div class="big">Nothing dated ahead</div></div>`;
  return html;
}

export function viewProject(space: string, id: string | undefined): string {
  const p = projectOf(space, id);
  if (!p) return `<div class="empty"><div class="big">Project not found</div></div>`;
  const ro = !writable(space);
  const open = openTasks().filter(t => t.space === space && t.projectId === id);
  const top = (sec: string | null) => open.filter(t => (t.sectionId || null) === sec && (!t.parentId || !open.some(x => x.id === t.parentId))).sort(byUrgency(todayStr()));
  const secs = S.sections.filter(x => x.space === space && x.projectId === id).sort(byOrder);
  const list = (secId: string | null) => `<ul class="tasks" data-list="${esc(secId || '')}" data-space="${space}" data-project="${id}">${withSubtasks(top(secId), 0, { drag: true, showSize: true })}</ul>`;
  let html = `<div class="view-head">${p.inbox ? '' : `<span style="font-size:22px">${hash(p.color, 24)}</span>`}<h1>${esc(p.name)}</h1>
    ${ro ? '' : `<button class="icon-btn" data-action="project-menu" data-space="${space}" data-id="${id}" title="Project actions">${icon.more()}</button>`}</div>`;
  if (multiSpace()) html += `<div class="view-sub">${esc(spaceOf(space)?.name)}</div>`;
  if (p.description) html += `<div class="view-sub md" style="display:block">${mdInline(p.description).replace(/\n/g, '<br>')}</div>`;
  html += list(null);
  if (!ro) html += addRow(`data-space="${space}" data-project="${id}"`);
  for (const x of secs) {
    const n = open.filter(t => t.sectionId === x.id).length;
    html += `<div style="height:16px"></div>` + group('sec:' + space + '/' + x.id, esc(x.name), list(x.id) + (ro ? '' : addRow(`data-space="${space}" data-project="${id}" data-section="${esc(x.id)}"`)), {
      count: n || '',
      action: ro ? '' : `<button class="icon-btn" data-action="section-menu" data-space="${space}" data-id="${esc(x.id)}">${icon.more(16)}</button>`,
    });
  }
  if (!ro) html += `<button class="add-section" data-action="add-section" data-space="${space}" data-project="${id}">Add section</button>`;
  if (!open.length && !secs.length) html += `<div class="empty"><div class="big">Nothing here yet</div>Press <b>Q</b> to add a task.</div>`;
  return html + completedBlock(space, p.id);
}

const fold = (s: string) => s.toLowerCase().replace(/ё/g, 'е');
export function viewSearch() {
  const q = S.view.params.q || '';
  let html = `<div class="view-head"><h1>Search</h1></div>
    <label class="search-box">${icon.search()}<input id="search-input" placeholder="Search tasks" value="${esc(q)}" autocomplete="off"></label>`;
  if (q.trim()) {
    const words = fold(q).split(/\s+/).filter(Boolean);
    const hits = S.tasks.filter(t => { const s = fold(t.title + ' ' + t.description + ' ' + (t.comments || []).map(c => c.text).join(' ')); return words.every(w => s.includes(w)); })
      .sort((a, b) => Number(!!a.done) - Number(!!b.done) || (a.due?.date || '9').localeCompare(b.due?.date || '9'));
    const pHits = S.projects.filter(p => words.every(w => fold(p.name).includes(w)));
    if (pHits.length) html += group('g:sp', 'Projects', pHits.map(p => projectItem(p, 0, false, '', '')).join(''), { collapsible: false });
    html += group('g:st', 'Tasks', hits.length ? `<ul class="tasks">${withRows(hits.slice(0, 200), { showProject: true })}</ul>` : '<div class="empty">No tasks found</div>', { count: hits.length, collapsible: false });
  }
  return html;
}

// Files the server could not load: they are skipped (not shown, not changed) until fixed in the repo.
export function viewProblems() {
  let html = `<div class="view-head"><h1>Data problems</h1></div>
    <div class="view-sub"><span>These files could not be read, so dodo skips them and never changes them. Fix them on GitHub or in the repo (the dodo-space skill helps); they come back on the next sync.</span></div>`;
  if (!problemCount()) return html + '<div class="empty"><div class="big">All files are fine</div></div>';
  for (const s of S.spaces.filter(s => s.problems?.length)) {
    html += group('g:problems:' + s.id, esc(s.name), s.problems.map(x => {
      const file = esc(x.file);
      const link = s.repo ? `<a href="https://github.com/${esc(s.repo)}/${x.file.endsWith('/') ? 'tree' : 'blob'}/HEAD/${x.file.split('/').map(encodeURIComponent).map(esc).join('/')}" target="_blank" rel="noopener"><code>${file}</code></a>` : `<code>${file}</code>`;
      return `<div class="problem">${link}<div class="muted">${esc(x.message)}</div></div>`;
    }).join(''), { collapsible: false, count: s.problems.length });
  }
  return html;
}

/** Moves overdue tasks to one date: those of the Today view, or the given ones (Review's Overdue). */
export function rescheduleOverdue(anchor: Element, from: Task[] = filterTasks(openTasks())): void {
  const t0 = todayStr();
  const over = from.filter((t): t is Dated => !!t.due && dueDay(t as Dated) < t0 && !!writable(t.space));
  datePicker(anchor, {
    value: null, onPick: async due => {
      if (!due) return;
      const bySpace = Map.groupBy(over, t => t.space);
      await mutate(() => {
        for (const t of S.tasks) if (over.some(o => tkey(o) === tkey(t))) t.due = { ...(t as Dated).due, date: due.date.slice(0, 10) + (t as Dated).due.date.slice(10) }; // as in over: dated
      }, () => Promise.all([...bySpace].flatMap(([space, list]) => list.map(t => api('PATCH', `/api/tasks/${enc(space)}/${enc(t.id)}`, { due: { ...t.due, date: due.date.slice(0, 10) + t.due.date.slice(10) } })))));
      toast(`${over.length} task${over.length === 1 ? '' : 's'} rescheduled`);
    },
  });
}

export function toggleCollapsed(key: string): void {
  S.collapsed[key] = !S.collapsed[key];
  if (!S.collapsed[key]) delete S.collapsed[key];
  saveCollapsed();
  // Sections are stored in the Space too, so others see the same.
  if (key.startsWith('sec:')) {
    const [space, id] = splitKey(key.slice(4));
    if (writable(space)) api('PATCH', `/api/sections/${enc(space)}/${enc(id)}`, { collapsed: !!S.collapsed[key] }).catch(() => {});
  }
  rerender();
}

