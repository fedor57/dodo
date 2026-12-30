// dodo web app: bootstrap, routing, event delegation, keyboard shortcuts, refresh.
import { S, hooks, tkey, taskByKey, splitKey, currentKey, homeSpace, inboxOf, projectOf, spaceOf, writable, problemCount, afterRender } from './core.ts';
import { loadState } from './api.ts';
import { esc } from './markup.ts';
import { icon } from './icons.ts';
import { viewUpcoming, viewProject, viewSearch, viewProblems, rescheduleOverdue, toggleCollapsed } from './views.ts';
import { showCompleted, openCompleted, reopenCompleted } from './completed.ts';
import { viewPlan } from './plan.ts';
import { viewGoals, goalAction } from './goals.ts';
import { arriveAt, closeItems, dropAddress, itemHref, pageUnder } from './address.ts';
import { openGoal } from './goal-detail.ts';
import { viewBoard, boardOf, viewWeek, viewReview, reviewItems, viewMessages, openEntry, openEvent, openMessage, dismissMessage, messageDialog, canChangeMessage, fitDashboard, showAll } from './dashboard.ts';
import { renderSidebar } from './sidebar.ts';
import { viewSecretary, loadIssues, showIssue, openIssue, replyIssue, wakeAssistant, tickElapsed } from './secretary.ts';
import { viewSettings, loadSettings, loadAssistant, connectAssistant, disconnectAssistant, copyPrompt, copyText } from './settings.ts';
import { enableDrag } from './drag.ts';
import { openQuickAdd } from './quickadd-ui.ts';
import { openDetail, refreshDetail, projectDialog, projectMenu, sectionDialog, sectionMenu } from './detail.ts';
import { completeTask, reopenTask, scheduleTask, taskMenu, moveTask, copyAddress } from './actions.ts';
import { closeTop, hasLayers, toast } from './pickers.ts';
import { ymd } from '../shared/dates.ts';
import type { View, Filter } from './core.ts';
import type { ApiError } from './api.ts';

// Elements by id; the static ones (index.html) are always there.
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;

// ---------- routing ----------
function parseHash(hash = location.hash): View {
  const [path, qs] = hash.replace(/^#\/?/, '').split('?');
  const parts = path.split('/').map(decodeURIComponent);
  const params = Object.fromEntries(new URLSearchParams(qs || ''));
  switch (parts[0]) {
    case 'inbox': return { name: 'inbox', params };
    case 'board': case 'today': return { name: 'today', params: parts[1] ? { ...params, space: parts[1], ...(parts[2] ? { name: parts[2] } : {}) } : params };
    case 'upcoming': return { name: 'upcoming', params };
    case 'search': return { name: 'search', params };
    case 'secretary': return { name: 'secretary', params };
    case 'problems': return { name: 'problems', params };
    case 'review': case 'overdue': return { name: 'review', params };
    case 'week': return { name: 'week', params };
    case 'messages': return { name: 'messages', params };
    case 'settings': return { name: 'settings', params: { ...params, ...(parts[1] ? { tab: parts[1] } : {}) } };
    case 'project': return { name: 'project', params: { space: parts[1], id: parts.slice(2).join('/') } };
    case 'space': return { name: 'today', params: { space: parts[1] } }; // older links: the Space's first board
    case 'goals': return { name: 'goals', params: { ...params, ...(parts[1] ? { space: parts[1] } : {}) } };
    case 'goal': return { name: 'goal', params: { ...params, space: parts[1], id: `goals/${parts[2] ?? ''}` } };
    case 'plan': return { name: 'plan', params: { space: parts[1] } };
    case 'event': case 'message': return { name: parts[0], params: { ...params, space: parts[1], id: parts.slice(2).join('/') } };
    case 'task': return { name: 'task', params: { space: parts[1], id: parts.slice(2).join('/') } };
    default: return { name: 'today', params };
  }
}

function route() {
  const v = parseHash();
  if (v.name === 'task' || v.name === 'goal' || v.name === 'event' || v.name === 'message') { openItem(v); return; }
  closeItems();
  const hash = location.hash || '#/today';
  if (hash !== S.returnHash) showPage(hash, v);
  else if (v.name === 'secretary' && v.params.open) showIssue(v.params.open);
}

function showPage(hash: string, v: View) {
  S.returnHash = hash;
  S.view = v;
  document.body.classList.remove('drawer');
  if (v.name === 'secretary') { loadIssues(); loadAssistant(); }
  if (v.name === 'settings') loadSettings();
  render();
  $('main')!.scrollTop = 0;
  if (v.name === 'secretary' && v.params.open) showIssue(v.params.open);
}

/** An address of one item: its dialog, over the page it was opened from (ui/address.ts). */
function openItem(v: Extract<View, { name: 'task' | 'goal' | 'event' | 'message' }>) {
  const { space, id } = v.params;
  const under = pageUnder({ goal: `#/goals/${encodeURIComponent(space)}`, message: '#/messages', task: '#/today', event: '#/today' }[v.name]);
  const t = v.name === 'task' ? taskByKey(currentKey(`${space}/${id}`)) : undefined;
  if (t && tkey(t) !== `${space}/${id}`) history.replaceState(history.state, '', itemHref('task', t.space, t.id)); // renamed since
  const opened = arriveAt(!!t || v.name === 'goal');
  if (under !== S.returnHash) showPage(under, parseHash(under));
  if (opened) return;
  switch (v.name) {
    case 'task': if (t) openDetail(t); else void openCompleted(space, id); break;
    case 'goal': openGoal(space, id, { at: v.params.at, from: v.params.from, to: v.params.to, before: v.params.before, in: v.params.in }); break;
    case 'event': openEvent(space, id, v.params.day); break;
    case 'message': {
      const m = spaceOf(space)?.messages.find(x => x.id === id);
      if (m && canChangeMessage(m)) { messageDialog(space, id); break; }
      toast(m ? 'Only its author can change this message' : 'This message is not there any more');
      dropAddress(location.hash);
    }
  }
}

function viewTitle() {
  const v = S.view;
  if (v.name === 'project') return projectOf(v.params.space, v.params.id)?.name || '';
  if (v.name === 'today') return boardOf(v.params)?.title || 'Board';
  return ({ today: 'Board', upcoming: 'Upcoming', inbox: 'Inbox', search: 'Search', secretary: 'Secretary', problems: 'Data problems', review: 'Review', week: 'Week', messages: 'Messages', plan: 'Plan', settings: 'Settings', goals: 'Goals' } as Partial<Record<View['name'], string>>)[v.name] || '';
}

// ---------- render ----------
function render() {
  if (!S.user) return;
  renderSidebar();
  const v = S.view;
  S.listKeys = [];
  const focus = document.activeElement?.id;
  const caret = (document.activeElement as HTMLInputElement | null)?.selectionStart; // undefined unless a text field
  let html: string;
  switch (v.name) {
    case 'inbox': { const sp = homeSpace(); html = sp ? viewProject(sp, inboxOf(sp)?.id) : ''; break; }
    case 'project': html = viewProject(v.params.space, v.params.id); break;
    case 'upcoming': html = viewUpcoming(); break;
    case 'search': html = viewSearch(); break;
    case 'review': html = viewReview(); break;
    case 'week': html = viewWeek(v.params); break;
    case 'messages': html = viewMessages(); break;
    case 'goals': html = viewGoals(v.params); break;
    case 'plan': html = viewPlan(v.params.space); break;
    case 'secretary': html = viewSecretary(); break;
    case 'problems': html = viewProblems(); break;
    case 'settings': html = viewSettings(v.params.tab); break;
    default: html = viewBoard(v.params);
  }
  const drafts = ['reply-text', 'fire-url', 'fire-token'].map((id): [string, string | undefined] => [id, $<HTMLTextAreaElement>(id)?.value]); // keep drafts across re-renders
  const unfolded = [...document.querySelectorAll('#view details[id][open]')].map(d => d.id);
  $('view')!.innerHTML = html;
  for (const id of unfolded) $(id)?.setAttribute('open', '');
  const fam = v.name === 'today' && boardOf(v.params)?.view === 'family';
  $('view')!.className = fam || v.name === 'week' ? 'wide' : v.name === 'today' ? 'mid' : '';
  fitDashboard();
  for (const [id, v] of drafts) if (v && $(id)) $<HTMLTextAreaElement>(id)!.value = v;
  $('topbar-title')!.textContent = viewTitle();
  document.title = `${viewTitle() || 'dodo'} · dodo`;
  if (focus && $(focus)) { $(focus)!.focus(); try { $<HTMLInputElement>(focus)!.setSelectionRange(caret ?? null, caret ?? null); } catch {} }
  renderSync();
  refreshDetail();
  for (const f of afterRender) f();
}
hooks.render = render;

function renderSync() {
  const errs = S.spaces.filter(s => s.sync?.error);
  const el = $('sync-status')!;
  const n = problemCount();
  el.className = errs.length || n ? 'error' : '';
  el.innerHTML = (errs.length ? `${icon.sync(12)} sync problem` : '')
    + (n ? ` <a href="#/problems">${icon.warn(12)} ${n} file${n === 1 ? '' : 's'} skipped</a>` : '');
  el.title = errs.map(s => `${s.name}: ${s.sync.error}`).join('\n');
}

// ---------- events ----------
// data-* attributes read below are always rendered together with their data-action.
document.addEventListener('click', e => {
  const target = e.target as Element;
  const a = target.closest<HTMLElement>('[data-action]');
  if (!a) return;
  const act = a.dataset.action;
  const row = a.closest<HTMLElement>('.task');
  const t = row && taskByKey(row.dataset.key!);
  if (row && a.closest('.detail')) return; // handled by the detail modal
  switch (act) {
    case 'complete': e.stopPropagation(); if (t) (t.done ? reopenTask(t) : completeTask(t, row)); break;
    case 'open': if (!target.closest('a') && t) openDetail(t); break;
    case 'show-completed': showCompleted(a.dataset.space!, a.dataset.id!, a.dataset.year ? Number(a.dataset.year) : null); break;
    case 'open-completed': if (!target.closest('a')) openCompleted(a.dataset.space!, a.dataset.id!); break;
    case 'reopen-completed': reopenCompleted(a.dataset.space!, a.dataset.id!); break;
    case 'edit': if (t) openDetail(t); break;
    case 'schedule': if (t) scheduleTask(a, t); break;
    case 'task-menu': if (t) taskMenu(a, t, { openDetail }); break;
    case 'quick-add': {
      e.preventDefault();
      const v = S.view;
      const ctx = v.name === 'project' ? { space: v.params.space, projectId: v.params.id } : v.name === 'inbox' ? { space: homeSpace() } : v.name === 'today' ? { date: ymd(new Date()) } : {};
      // The + of the app opens the tab used last; on the Secretary page that one; "Add task" in a list: a task.
      const inList = !!(a.dataset.space || a.dataset.date);
      const board = v.name === 'today' || v.name === 'week' ? boardOf(v.params) : undefined;
      openQuickAdd({ ...(board && (spaceOf(board.space)?.members.length ?? 0) > 1 ? { tellSpace: board.space } : {}), ...(inList ? { tab: 'task' as const } : v.name === 'secretary' ? { tab: 'secretary' as const } : {}), ...ctx, ...(a.dataset.space ? { space: a.dataset.space, projectId: a.dataset.project, sectionId: a.dataset.section } : {}), ...(a.dataset.date ? { date: a.dataset.date } : {}) });
      break;
    }
    case 'toggle': e.preventDefault(); e.stopPropagation(); toggleCollapsed(a.dataset.key!); break;
    case 'filter': S.filter = a.dataset.filter as Filter; render(); break;
    case 'reschedule': if (S.view.name === 'review') rescheduleOverdue(a, reviewItems().overdue); else rescheduleOverdue(a); break;
    case 'add-project': e.preventDefault(); projectDialog({ space: a.dataset.space! }); break;
    case 'project-menu': projectMenu(a, a.dataset.space!, a.dataset.id!); break;
    case 'section-menu': sectionMenu(a, a.dataset.space!, a.dataset.id!); break;
    case 'add-section': sectionDialog({ space: a.dataset.space!, projectId: a.dataset.project! }); break;
    case 'connect-assistant': connectAssistant(); break;
    case 'disconnect-assistant': disconnectAssistant(); break;
    case 'copy-text': copyText(a.dataset.text!); break;
    case 'copy-prompt': copyPrompt(); break;
    case 'wake-assistant': wakeAssistant(a.dataset.key!); break;
    case 'load-issues': loadIssues(); break;
    case 'open-issue': if (!target.closest('a')) openIssue(a.dataset.key!); break;
    case 'reply-issue': replyIssue(a.dataset.key!); break;
    case 'entry-open': openEntry(a); break;
    case 'message-done': e.stopPropagation(); dismissMessage(a); break;
    case 'message-open': openMessage(a); break;
    case 'announce': messageDialog(a.dataset.space); break;
    case 'message-edit': { const r = a.closest<HTMLElement>('.message')!; const m = spaceOf(r.dataset.space!)?.messages.find(x => x.id === r.dataset.id); if (m && canChangeMessage(m)) messageDialog(r.dataset.space, r.dataset.id); break; }
    case 'goal-periods': case 'goal-new': case 'goal-notes': case 'goal-keep': case 'goal-keep-all': case 'goal-done': goalAction(act, a); break;
    case 'fit-more': showAll(a); break;
    case 'theme': cycleTheme(); break;
    case 'nav-back': history.back(); break;
    case 'nav-forward': history.forward(); break;
    case 'copy-address': copyAddress(); break;
    case 'open-drawer': document.body.classList.add('drawer'); break;
    case 'close-drawer': document.body.classList.remove('drawer'); break;
  }
});

document.addEventListener('input', e => {
  if ((e.target as HTMLElement).id === 'search-input') {
    const q = (e.target as HTMLInputElement).value;
    history.replaceState(null, '', '#/search' + (q ? '?q=' + encodeURIComponent(q) : ''));
    S.returnHash = location.hash;
    S.view.params.q = q;
    render();
  }
});
document.addEventListener('keydown', e => {
  if ((e.target as HTMLElement).id === 'reply-text' && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && S.thread) replyIssue(S.thread.key);
});

// Mobile swipe on task rows: right = complete, left = schedule.
let touch: { row: HTMLElement; x: number; y: number; dx?: number } | null = null;
document.addEventListener('touchstart', e => {
  const row = (e.target as Element).closest<HTMLElement>('#view .task');
  if (row) touch = { row, x: e.touches[0].clientX, y: e.touches[0].clientY };
}, { passive: true });
document.addEventListener('touchmove', e => {
  if (!touch) return;
  const dx = e.touches[0].clientX - touch.x, dy = e.touches[0].clientY - touch.y;
  if (Math.abs(dy) > Math.abs(dx)) { touch.row.style.transform = ''; touch = null; return; }
  touch.dx = dx;
  touch.row.style.transform = `translateX(${Math.max(-80, Math.min(80, dx))}px)`;
}, { passive: true });
document.addEventListener('touchend', () => {
  if (!touch) return;
  const { row, dx = 0 } = touch;
  touch = null;
  row.style.transform = '';
  const t = taskByKey(row.dataset.key!);
  if (!t || !writable(t.space)) return;
  if (dx > 70) completeTask(t, row);
  else if (dx < -70) scheduleTask(row.querySelector('.t-body')!, t);
});

// ---------- keyboard ----------
let gPending = false;
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (hasLayers()) { e.preventDefault(); closeTop(); }
    else document.body.classList.remove('drawer');
    return;
  }
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName) || (e.target as HTMLElement).isContentEditable;
  if (typing || e.metaKey || e.ctrlKey || e.altKey || hasLayers()) return;
  if (gPending) {
    gPending = false;
    const to = { i: '#/inbox', t: '#/board', r: '#/review', u: '#/upcoming', m: '#/messages', s: '#/secretary' }[e.key];
    if (to) { e.preventDefault(); location.hash = to; }
    return;
  }
  if (e.key === 'g') { gPending = true; setTimeout(() => { gPending = false; }, 1200); return; }
  if (e.key === 'q') { e.preventDefault(); document.querySelector<HTMLElement>('[data-action=quick-add]')!.click(); }
  if (e.key === '/' || e.key === 'f') { e.preventDefault(); location.hash = '#/search'; setTimeout(() => $('search-input')?.focus(), 0); }
});

// ---------- theme ----------
function applyTheme() {
  const t = localStorage.getItem('dodo-theme') || 'system';
  document.documentElement.dataset.theme = t === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : t;
}
function cycleTheme() {
  const order = ['system', 'light', 'dark'];
  const cur = localStorage.getItem('dodo-theme') || 'system';
  const next = order[(order.indexOf(cur) + 1) % 3];
  localStorage.setItem('dodo-theme', next);
  applyTheme();
  render();
  toast(`Theme: ${next}`, { timeout: 1500 });
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { applyTheme(); render(); });

// ---------- refresh ----------
// Tasks: a cheap "anything new?" poll (the server answers "unchanged" from a tag of Space versions).
// Requests: every 20 s on the Secretary page, every 60 s elsewhere (for the "needs you" count).
// While the secretary has a request and you look at it (that page, or the add dialog it was sent
// from), both are asked every 3 s, and requests every second while your assistant works on one.
const busy = () => S.issues.some(i => i.next === 'secretary' && (S.view.name === 'secretary' || S.watching.has(`${i.space}/${i.number}`)));
let refreshing = false;
async function refresh() {
  if (document.hidden || refreshing) return;
  refreshing = true;
  try { if (await loadState({ ifChanged: true })) render(); } catch (e) { console.warn('refresh failed', e); } finally { refreshing = false; }
}
let issuesAt = 0, asking = false;
function refreshIssues(force = false) {
  if (document.hidden || !S.github) return;
  const live = busy() && S.issues.some(i => i.assistant?.status === 'queued' || i.assistant?.status === 'working');
  const every = live ? 900 : busy() ? 2900 : S.view.name === 'secretary' ? 20000 : 60000;
  if (asking || !(force || Date.now() - issuesAt >= every)) return;
  issuesAt = Date.now(); asking = true;
  loadIssues({ quiet: true }).finally(() => { asking = false; });
}
const wake = () => { if (Date.now() - (S.loadedAt || 0) > 5000) refresh(); refreshIssues(S.view.name === 'secretary'); };
addEventListener('focus', wake);
document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
setInterval(refresh, 15000);
setInterval(() => { refreshIssues(); tickElapsed(); }, 1000);
setInterval(() => { if (busy()) refresh(); }, 3000);
addEventListener('hashchange', route);
// The app window's Back and Forward are dim when there is nowhere to go, where the browser tells.
const nav = (window as { navigation?: EventTarget & { canGoBack: boolean; canGoForward: boolean } }).navigation;
const drawNav = () => { if (nav) { $<HTMLButtonElement>('nav-back')!.disabled = !nav.canGoBack; $<HTMLButtonElement>('nav-forward')!.disabled = !nav.canGoForward; } };
nav?.addEventListener('currententrychange', drawNav);
drawNav();
let fitTimer = 0;
addEventListener('resize', () => { window.clearTimeout(fitTimer); fitTimer = window.setTimeout(fitDashboard, 100); });
// Re-render at midnight so "Today" moves on.
let day = ymd(new Date());
// A new day re-renders everything; on a personal board every minute too ("in 40 min", the now line).
setInterval(() => {
  if (ymd(new Date()) !== day) { day = ymd(new Date()); render(); }
  else if (S.view.name === 'today' && boardOf(S.view.params)?.view === 'personal' && !document.hidden) render();
}, 60000);

// ---------- boot ----------
$('menu-btn')!.innerHTML = icon.menu();
$('nav-back')!.innerHTML = icon.left(18);
$('nav-forward')!.innerHTML = icon.right(18);
$('nav-link')!.innerHTML = icon.link(16);
$('fab')!.innerHTML = icon.plus(28);
$('main')!.addEventListener('scroll', () => $('topbar')!.classList.toggle('scrolled', $('main')!.scrollTop > 40));
enableDrag($('view')!);

try {
  await loadState();
  route();
  if (S.github) loadIssues();
} catch (err) {
  const e = err as ApiError;
  $('view')!.innerHTML = `<div class="empty"><div class="big">${e.status === 401 ? 'Not signed in' : e.status === 403 ? 'No access' : 'Could not load'}</div>${esc(e.message)}</div>`;
}

// Drop a task on a sidebar project to move it there.
$('sidebar')!.addEventListener('dragover', e => { if ((e.target as Element).closest('[data-drop-project]')) e.preventDefault(); });
$('sidebar')!.addEventListener('drop', async e => {
  const target = (e.target as Element).closest<HTMLElement>('[data-drop-project]');
  const key = e.dataTransfer?.getData('text/plain') ?? ''; // always set on drop events
  const t = taskByKey(key);
  if (!target || !t) return;
  e.preventDefault();
  const [space, projectId] = splitKey(target.dataset.dropProject!);
  moveTask(t, { space, projectId, sectionId: null });
});
