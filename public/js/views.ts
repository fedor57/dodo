// Sidebar and main views.
import {
  S, esc, enc, splitKey, icon, hash, md, mdInline, firstLine, tkey, childrenOf, openTasks, treeOf, projectOf, sectionOf, spaceOf, writable,
  multiSpace, homeSpace, inboxOf, filterTasks, todayStr, dateTone, fmtDate, dayDiff, memberName, assignees, saveCollapsed, api, rerender, mutate,
} from './core.ts';
import { byOrder, byUrgency } from '../lib/model.ts';
import { ymd, fromYmd, addDays, WD_LONG, WD_SHORT, MON_SHORT } from '../lib/dates.ts';
import { datePicker, toast } from './pickers.ts';
import { updateTask } from './actions.ts';
import type { Task, Project, Due, Ymd, Issue, IssueDetail, IssueState, Message } from '../lib/types.ts';

/** A task with a due date. */
type Dated = Task & { due: Due };
export interface RowOptions { showProject?: boolean; depth?: number; drag?: boolean; showDate?: boolean }
// A sidebar count: a number, '' for none, or one that can be highlighted.
type Count = number | string | { n: number | string; alert: boolean };

const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// ---------- sidebar ----------
export function renderSidebar() {
  const v = S.view;
  const open = openTasks();
  const t0 = todayStr();
  const dueToday = filterTasks(open).filter((t): t is Dated => !!t.due && t.due.date.slice(0, 10) <= t0);
  const overdue = dueToday.some(t => t.due.date.slice(0, 10) < t0);
  const count = (space: string, pid: string) => open.filter(t => t.space === space && t.projectId === pid).length || '';
  const home = homeSpace();
  const inbox = home && inboxOf(home);
  const active = (name: string, params: Record<string, string> = {}) => v.name === name && Object.entries(params).every(([k, x]) => v.params[k] === x) ? ' active' : '';
  const nav = (href: string, ic: string, label: string, cnt: Count = '', cls = '') => `<a class="nav-item${cls}" href="${href}"><span class="ic">${ic}</span><span class="label">${label}</span><span class="count${typeof cnt === 'object' && cnt.alert ? ' alert' : ''}">${typeof cnt === 'object' ? cnt.n : cnt}</span></a>`;
  const favs = S.projects.filter(p => p.favorite);

  let html = `
    <div class="sb-user"><span class="avatar">${esc((S.user?.name || '?')[0].toUpperCase())}</span><span class="name">${esc(S.user?.name || '')}</span>
      <button class="icon-btn" data-action="theme" title="Theme">${document.documentElement.dataset.theme === 'dark' ? icon.moon(16) : icon.sun(16)}</button>
      ${S.auth === 'cloudflare' ? `<a class="icon-btn" href="/cdn-cgi/access/logout" title="Sign out">${icon.logout(16)}</a>` : ''}</div>
    <button class="nav-item add" data-action="quick-add" style="width:100%"><span class="ic">${icon.plus(20)}</span><span class="label">Add task</span></button>
    ${nav('#/search', icon.search(), 'Search', '', active('search'))}
    ${inbox ? nav('#/inbox', icon.inbox(), 'Inbox', count(home, inbox.id), active('inbox')) : ''}
    ${nav('#/today', icon.today(), 'Today', { n: dueToday.length || '', alert: overdue }, active('today'))}
    ${nav('#/upcoming', icon.upcoming(), 'Upcoming', '', active('upcoming'))}
    ${problemCount() ? nav('#/problems', icon.warn(), 'Data problems', { n: problemCount(), alert: true }, active('problems')) : ''}
    ${nav('#/secretary', icon.message(), 'Secretary', S.issues.filter(i => i.next === 'you').length ? { n: S.issues.filter(i => i.next === 'you').length, alert: true } : '', active('secretary'))}`;

  if (favs.length) {
    html += `<div class="sb-group"><div class="sb-head"><span class="label">Favorites</span></div>
      ${favs.map(p => projectItem(p, 0, false, count(p.space, p.id), active('project', { space: p.space, id: p.id }))).join('')}</div>`;
  }
  for (const sp of S.spaces) {
    const key = 'space:' + sp.id;
    const collapsed = S.collapsed[key];
    html += `<div class="sb-group"><div class="sb-head">
        <a class="label" href="#/space/${sp.id}" title="Overview of ${esc(sp.name)}" style="text-decoration:none">${multiSpace() ? esc(sp.name) : 'My Projects'}</a>
        ${writable(sp.id) ? `<button class="hover-btn" data-action="add-project" data-space="${sp.id}" title="Add project">${icon.plus(16)}</button>` : ''}
        <button class="hover-btn chev${collapsed ? ' collapsed' : ''}" data-action="toggle" data-key="${key}" title="Collapse">${icon.chevron(16)}</button></div>`;
    if (!collapsed) {
      if (sp.members.length > 1) html += nav(`#/space/${sp.id}`, icon.people(), 'Overview', '', active('space', { space: sp.id }));
      let hideBelow = null;
      for (const { p, depth, hasChildren } of treeOf(sp.id)) {
        if (p.inbox && sp.id === home) continue;
        if (hideBelow !== null && depth > hideBelow) continue;
        hideBelow = null;
        const pc = S.collapsed['p:' + sp.id + '/' + p.id];
        if (pc) hideBelow = depth;
        html += projectItem(p, depth, hasChildren, count(sp.id, p.id), active('project', { space: sp.id, id: p.id }), pc);
      }
    }
    html += '</div>';
  }
  document.getElementById('sidebar')!.innerHTML = html;
}

function projectItem(p: Project, depth: number, hasChildren: boolean, cnt: number | string, activeCls: string, collapsed?: boolean): string {
  return `<a class="nav-item proj-item${activeCls}" href="#/project/${p.space}/${p.id}" style="--indent:${depth * 25}px" data-drop-project="${p.space}/${p.id}">
    ${hasChildren ? `<button class="chev${collapsed ? ' collapsed' : ''}" data-action="toggle" data-key="p:${p.space}/${p.id}">${icon.chevron(14)}</button>` : ''}
    <span class="ic">${p.inbox ? icon.inbox() : hash(p.color, 17)}</span><span class="label">${esc(p.name)}</span><span class="count">${cnt}</span></a>`;
}

// ---------- task row ----------
export function taskRow(t: Task, { showProject = false, depth = 0, drag = false, showDate = true }: RowOptions = {}): string {
  const kids = S.tasks.filter(x => x.space === t.space && x.parentId === t.id);
  const kidsOpen = kids.filter(x => !x.done).length;
  const p = projectOf(t.space, t.projectId);
  const sec = t.sectionId && sectionOf(t.space, t.sectionId);
  const meta = [];
  if (t.due && showDate) {
    const d = t.due.date;
    meta.push(`<span class="chip d-${dateTone(d.slice(0, 10))}">${icon.calendar(12)}${esc(fmtDate(d))}${t.due.recurring ? icon.repeat(12) : ''}</span>`);
  } else if (t.due?.recurring || (t.due && t.due.date.length > 10)) {
    meta.push(`<span class="chip d-${dateTone(t.due.date.slice(0, 10))}">${t.due.date.length > 10 ? icon.clock(12) + esc(t.due.date.slice(11, 16)) : ''}${t.due.recurring ? icon.repeat(12) : ''}</span>`);
  }
  if (t.deadline) meta.push(`<span class="chip d-${dateTone(t.deadline) === 'overdue' ? 'overdue' : 'later'}" title="Deadline">${icon.target(12)}${esc(fmtDate(t.deadline))}</span>`);
  if (kids.length) meta.push(`<span class="chip">${icon.subtasks(12)}${kids.length - kidsOpen}/${kids.length}</span>`);
  if (t.comments?.length) meta.push(`<span class="chip">${icon.comment(12)}${t.comments.length}</span>`);
  const who = assignees(t).map(e => memberName(t.space, e));
  if (who.length && (spaceOf(t.space)?.members.length ?? 0) > 1) meta.push(`<span class="chip" title="${esc(who.join(', '))}">${icon.person(12)}${esc(who.length > 2 ? `${who[0]} +${who.length - 1}` : who.join(', '))}</span>`);
  if (showProject && p) meta.push(`<span class="proj">${esc(p.name)}${sec ? ' / ' + esc(sec.name) : ''}${multiSpace() ? ` <span class="faint">· ${esc(spaceOf(t.space)?.name)}</span>` : ''} ${p.inbox ? icon.inbox(12) : hash(p.color, 12)}</span>`);
  const ro = !writable(t.space);
  return `<li class="task${t.done ? ' done' : ''}" data-key="${esc(tkey(t))}" style="--depth:${depth}" ${drag && !ro ? 'draggable="true"' : ''}>
    <button class="check pr${t.priority || 4}" data-action="complete" aria-label="Complete" ${ro ? 'disabled' : ''}><span class="ring">${icon.check(10)}</span></button>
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

function group(key: string, title: string, body: string, { action = '', count = '', collapsible = true }: { action?: string; count?: number | string; collapsible?: boolean } = {}): string {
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
export function viewToday() {
  const t0 = todayStr();
  const open = filterTasks(openTasks()).filter((t): t is Dated => !!t.due);
  const over = open.filter(t => dueDay(t) < t0).sort((a, b) => a.due.date.localeCompare(b.due.date) || a.priority - b.priority);
  const today = open.filter(t => dueDay(t) === t0).sort(sortDay);
  const n = over.length + today.length;
  const d = new Date();
  let html = `<div class="view-head"><h1>Today</h1></div>
    <div class="view-sub">${icon.check(14)} ${n} task${n === 1 ? '' : 's'}</div>${filterChips()}`;
  if (over.length) html += group('g:overdue', 'Overdue', `<ul class="tasks">${withRows(over, { showProject: true })}</ul>`, { action: `<button class="action" data-action="reschedule">Reschedule</button>` });
  html += group('g:today', `${d.getDate()} ${MON_SHORT[d.getMonth()]} · Today · ${WD_LONG[d.getDay()]}`, `<ul class="tasks">${withRows(today, { showProject: true, showDate: false })}</ul>${addRow(`data-date="${t0}"`)}`, { collapsible: !!over.length });
  if (!n) html += `<div class="empty"><div class="big">All clear for today</div>Enjoy your day.</div>`;
  return html;
}

function withRows(list: Task[], opts: RowOptions): string { return list.map(t => { S.listKeys.push(tkey(t)); return taskRow(t, opts); }).join(''); }

export function viewUpcoming() {
  const t0 = todayStr();
  const start = fromYmd(S.view.params.from || t0);
  const weekStart = addDays(start, -((start.getDay() + 6) % 7));
  const open = filterTasks(openTasks()).filter((t): t is Dated => !!t.due);
  const over = open.filter(t => dueDay(t) < t0).sort((a, b) => a.due.date.localeCompare(b.due.date));
  const has = new Set(open.map(dueDay));
  const sel = S.view.params.from || t0;
  let html = `<div class="view-head"><h1>Upcoming</h1></div>${filterChips()}
    <div class="up-head"><span class="month">${MONTHS_LONG[weekStart.getMonth()]} ${weekStart.getFullYear()}</span>
      <button class="btn small outline" data-action="up-week" data-d="0">Today</button>
      <button class="icon-btn" data-action="up-week" data-d="-7" ${ymd(weekStart) <= t0 ? 'disabled style="opacity:.4"' : ''}>${icon.left()}</button>
      <button class="icon-btn" data-action="up-week" data-d="7">${icon.right()}</button></div>
    <div class="week-strip"><span></span>`;
  for (let i = 0; i < 7; i++) {
    const d = addDays(weekStart, i), s = ymd(d);
    html += `<button class="day${s === t0 ? ' today' : ''}${s === sel ? ' sel' : ''}${has.has(s) ? ' has' : ''}" data-action="up-day" data-d="${s}" ${s < t0 ? 'disabled style="opacity:.4"' : ''}><span>${WD_SHORT[d.getDay()]}</span><span class="n">${d.getDate()}</span><span class="dot"></span></button>`;
  }
  html += '<span></span></div>';
  if (over.length && sel === t0) html += group('g:overdue', 'Overdue', `<ul class="tasks">${withRows(over, { showProject: true })}</ul>`, { action: `<button class="action" data-action="reschedule">Reschedule</button>` });
  const first = fromYmd(sel < t0 ? t0 : sel);
  for (let i = 0; i < 35; i++) {
    const d = addDays(first, i), s = ymd(d);
    const list = open.filter(t => dueDay(t) === s).sort(sortDay);
    if (i >= 14 && !list.length) continue;
    const diff = dayDiff(s);
    const label = `${d.getDate()} ${MON_SHORT[d.getMonth()]} · ${diff === 0 ? 'Today · ' : diff === 1 ? 'Tomorrow · ' : ''}${WD_LONG[d.getDay()]}`;
    html += `<div id="day-${s}">` + group('g:day', label, `<ul class="tasks">${withRows(list, { showProject: true, showDate: false })}</ul>${addRow(`data-date="${s}"`)}`, { collapsible: false }) + '</div>';
  }
  return html;
}

export function viewProject(space: string, id: string | undefined): string {
  const p = projectOf(space, id);
  if (!p) return `<div class="empty"><div class="big">Project not found</div></div>`;
  const ro = !writable(space);
  const open = openTasks().filter(t => t.space === space && t.projectId === id);
  const top = (sec: string | null) => open.filter(t => (t.sectionId || null) === sec && (!t.parentId || !open.some(x => x.id === t.parentId))).sort(byUrgency(todayStr()));
  const secs = S.sections.filter(x => x.space === space && x.projectId === id).sort(byOrder);
  const list = (secId: string | null) => `<ul class="tasks" data-list="${esc(secId || '')}" data-space="${space}" data-project="${id}">${withSubtasks(top(secId), 0, { drag: true })}</ul>`;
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
  return html;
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

export function viewOverview(space: string): string {
  const sp = spaceOf(space);
  if (!sp) return `<div class="empty"><div class="big">Space not found</div></div>`;
  const t0 = todayStr(), t7 = ymd(addDays(fromYmd(t0), 7)), t14 = ymd(addDays(fromYmd(t0), 14));
  const open = openTasks().filter(t => t.space === space);
  const people: { email: string | null; name: string }[] = [...sp.members.map(m => ({ email: m.email, name: m.name })), { email: null, name: sp.members.length > 1 ? 'Unassigned' : sp.name }];
  let html = `<div class="view-head"><h1>${esc(sp.name)}</h1></div><div class="view-sub">What's due · ${sp.members.length} member${sp.members.length === 1 ? '' : 's'}${sp.repo ? ` · <a href="https://github.com/${esc(sp.repo)}" target="_blank" rel="noopener">${esc(sp.repo)}</a>` : ''}</div>`;
  for (const person of people) {
    const mine = open.filter(t => (person.email ? assignees(t).includes(person.email) : !assignees(t).length));
    const over = mine.filter((t): t is Dated => !!dueDay(t) && dueDay(t as Dated) < t0).sort((a, b) => a.due.date.localeCompare(b.due.date));
    const today = mine.filter((t): t is Dated => dueDay(t) === t0).sort(sortDay);
    const week = mine.filter((t): t is Dated => !!t.due && dueDay(t as Dated) > t0 && dueDay(t as Dated) <= t7).sort((a, b) => a.due.date.localeCompare(b.due.date));
    const dls = mine.filter((t): t is Task & { deadline: Ymd } => !!t.deadline && t.deadline <= t14).sort((a, b) => a.deadline.localeCompare(b.deadline));
    if (!person.email && !mine.length) continue;
    html += `<div class="person"><div class="person-head"><span class="avatar">${esc(person.name[0])}</span>${esc(person.name)}</div>
      <div class="stats"><span><b>${over.length}</b> overdue</span><span><b>${today.length}</b> today</span><span><b>${week.length}</b> next 7 days</span><span><b>${dls.length}</b> deadlines in 14 days</span></div>`;
    const part = (title: string, list: Task[], opts?: RowOptions) => list.length ? `<div class="sub-group-title">${title}</div><ul class="tasks">${withRows(list, { showProject: true, ...opts })}</ul>` : '';
    html += part('Overdue', over) + part('Today', today, { showDate: false }) + part('Next 7 days', week) + part('Deadlines', dls);
    if (!over.length && !today.length && !week.length && !dls.length) html += '<div class="faint">Nothing due.</div>';
    html += '</div>';
  }
  return html;
}

export const problemCount = () => S.spaces.reduce((n, s) => n + (s.problems?.length || 0), 0);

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

export function viewSecretary() {
  const targets = S.spaces.filter(s => s.repo && writable(s.id));
  let html = `<div class="view-head"><h1>Tell the secretary</h1></div>
    <div class="view-sub">Anything that isn't a ready task: notes, plans, a forwarded letter. It becomes a GitHub issue that the agent sorts out.</div>`;
  if (!S.github) html += `<div class="capture faint">GitHub isn't configured on the server (set <code>GITHUB_TOKEN</code> or a GitHub App), so the capture box is off.</div>`;
  else if (!targets.length) html += `<div class="capture faint">No Space has a GitHub repo configured.</div>`;
  else html += `<div class="capture"><textarea id="capture-text" placeholder="e.g. Pay the council tax next week, and remind me to book the dentist for the kids"></textarea>
    <div class="bar">${targets.length > 1 ? `<select class="plain" id="capture-space">${targets.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select>` : `<input type="hidden" id="capture-space" value="${targets[0].id}"><span class="muted">${esc(targets[0].name)}</span>`}
      <span class="grow"></span><button class="btn primary" data-action="capture">Send</button></div></div>`;
  const key = (i: Issue) => `${i.space}/${i.number}`;
  html += group('g:issues', 'Open requests', S.issues.length
    ? S.issues.map(i => `<div class="issue${S.thread?.key === key(i) ? ' open' : ''}" data-action="open-issue" data-key="${esc(key(i))}">${badge(i)}<span class="i-title">${esc(i.title)}</span>${multiSpace() ? `<span class="faint">${esc(spaceOf(i.space)?.name)}</span>` : ''}<a class="faint" href="${esc(i.url)}" target="_blank" rel="noopener" title="Open on GitHub">#${i.number}</a></div>${S.thread?.key === key(i) ? viewThread(i) : ''}`).join('')
    : '<div class="empty">Nothing waiting.</div>', { collapsible: false, action: `<button class="action" data-action="load-issues">Refresh</button>` });
  return html;
}

const STATE_LABEL: Record<IssueState, string> = { new: 'New', 'in-progress': 'In progress', 'needs-you': 'Needs you', open: 'Open', closed: 'Done' };
const badge = (i: Issue) => (i.answered ? '<span class="badge answered">Answered</span>' : `<span class="badge ${esc(i.state)}">${STATE_LABEL[i.state] || esc(i.state)}</span>`);

// The conversation of one request, and a reply box (posted by the bot, signed with your name).
function viewThread(i: Issue): string {
  const t = S.thread;
  if (!t) throw new Error('no open request');
  if (t.error) return `<div class="thread"><div class="faint">${esc(t.error)}</div></div>`;
  if (!t.data) return '<div class="thread"><div class="faint">Loading…</div></div>';
  const fmt = (at: string) => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const who = (m: Message) => m.as === 'secretary' ? 'Secretary' : esc(m.from.name || m.from.login || m.from.email || 'Someone') + (m.as === 'person' && !m.trusted ? ' <span class="faint">(not an editor)</span>' : '');
  const msgs = t.data.messages.map(m => `<div class="msg ${m.as}"><div class="msg-head"><b>${who(m)}</b> <span class="faint">${fmt(m.at)}</span></div><div class="msg-body">${md(m.text)}</div></div>`).join('');
  const tasks = t.data.tasks.length ? `<div class="faint msg-tasks">Tasks: ${t.data.tasks.map(x => `<a href="#/task/${enc(i.space)}/${x.id.split('/').map(enc).join('/')}">${esc(x.title)}</a>`).join(', ')}</div>` : '';
  const canReply = writable(i.space);
  return `<div class="thread">${msgs}${tasks}${canReply ? `<div class="capture reply"><textarea id="reply-text" placeholder="${i.next === 'you' ? 'Answer the secretary…' : 'Add to this request…'}"></textarea>
    <div class="bar"><span class="faint">Posted by dodo as you</span><span class="grow"></span><button class="btn primary" data-action="reply-issue" data-key="${esc(t.key)}">Reply</button></div></div>` : ''}</div>`;
}

export async function openIssue(key: string): Promise<void> {
  if (S.thread?.key === key) { S.thread = null; return rerender(); }
  S.thread = { key, data: null };
  rerender();
  await loadThread(key);
}

async function loadThread(key: string): Promise<void> {
  const [space, number] = [key.slice(0, key.lastIndexOf('/')), key.slice(key.lastIndexOf('/') + 1)];
  try {
    const data = await api<IssueDetail>('GET', `/api/issues/${encodeURIComponent(space)}/${number}`);
    if (S.thread?.key === key) { S.thread.data = data; rerender(); }
  } catch (e) { if (S.thread?.key === key) { S.thread.error = (e as Error).message; rerender(); } }
}

export async function replyIssue(key: string): Promise<void> {
  const el = document.getElementById('reply-text') as HTMLTextAreaElement | null;
  const text = el?.value.trim();
  if (!text) return;
  const [space, number] = [key.slice(0, key.lastIndexOf('/')), key.slice(key.lastIndexOf('/') + 1)];
  try {
    await api('POST', `/api/issues/${encodeURIComponent(space)}/${number}/comments`, { text });
    el!.value = ''; // text came from it
    toast('Reply sent: the secretary will pick it up');
    await Promise.all([loadThread(key), loadIssues()]);
  } catch (e) { toast((e as Error).message, { error: true }); }
}

// quiet: a background poll (no error toasts). The open thread reloads when its request changed.
export async function loadIssues({ quiet = false }: { quiet?: boolean } = {}): Promise<void> {
  if (!S.github) return;
  try {
    const before = S.thread && S.issues.find(i => `${i.space}/${i.number}` === S.thread?.key);
    S.issues = await api<Issue[]>('GET', '/api/issues');
    const after = S.thread && S.issues.find(i => `${i.space}/${i.number}` === S.thread?.key);
    rerender();
    if (before && after && S.thread && (before.updatedAt !== after.updatedAt || before.comments !== after.comments)) loadThread(S.thread.key);
  } catch (e) { if (!quiet) toast((e as Error).message, { error: true }); }
}

// The capture box is on the page whenever this runs (its Send button or ⌘Enter in it).
export async function sendCapture(): Promise<void> {
  const text = (document.getElementById('capture-text') as HTMLTextAreaElement).value.trim();
  const space = (document.getElementById('capture-space') as HTMLInputElement | HTMLSelectElement).value;
  if (!text) return;
  try {
    const issue = await api<Issue>('POST', '/api/capture', { space, text });
    (document.getElementById('capture-text') as HTMLTextAreaElement).value = '';
    S.issues = [{ comments: 0, ...issue }, ...S.issues.filter(i => !(i.space === issue.space && i.number === issue.number))];
    rerender();
    toast(`Sent as #${issue.number}`, { action: 'Open', onAction: () => window.open(issue.url, '_blank') });
  } catch (e) { toast((e as Error).message, { error: true }); }
}

export function rescheduleOverdue(anchor: Element): void {
  const t0 = todayStr();
  const over = filterTasks(openTasks()).filter((t): t is Dated => !!t.due && dueDay(t as Dated) < t0 && !!writable(t.space));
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

// ---------- drag and drop (project view) ----------
// Dragging moves a task to another section (or out of its parent). There is no manual order:
// lists sort by priority, closeness of the date, and name.
export function enableDrag(container: HTMLElement): void {
  let dragKey: string | null = null;
  container.addEventListener('dragstart', e => {
    const li = (e.target as Element).closest<HTMLElement>('.task[draggable]');
    if (!li) return;
    dragKey = li.dataset.key!; // task rows carry their key
    li.classList.add('dragging');
    if (e.dataTransfer) { // always set on drag events
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragKey);
    }
  });
  container.addEventListener('dragend', () => { dragKey = null; container.querySelectorAll('.dragging,.drop-target').forEach(x => x.classList.remove('dragging', 'drop-target')); });
  container.addEventListener('dragover', e => {
    if (!dragKey) return;
    const ul = (e.target as Element).closest<HTMLElement>('ul.tasks[data-project]');
    if (!ul) return;
    e.preventDefault();
    container.querySelectorAll('.drop-target').forEach(x => x !== ul && x.classList.remove('drop-target'));
    ul.classList.add('drop-target');
  });
  container.addEventListener('drop', e => {
    const ul = (e.target as Element).closest<HTMLElement>('ul.tasks[data-project]');
    if (!dragKey || !ul) return;
    e.preventDefault();
    const [space, id] = splitKey(dragKey);
    if (space !== ul.dataset.space) return;
    const t = S.tasks.find(x => x.space === space && x.id === id);
    const sectionId = ul.dataset.list || null;
    if (t && ((t.sectionId || null) !== sectionId || t.parentId)) updateTask(t, { sectionId, parentId: null });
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
