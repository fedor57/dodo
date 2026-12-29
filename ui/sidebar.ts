// The sidebar: user, navigation, favorites and each Space's projects.
import { S, openTasks, treeOf, writable, multiSpace, problemCount } from './core.ts';
import { esc, hash } from './markup.ts';
import { icon } from './icons.ts';
import { reviewItems, showingNow, myBoards, boardOf, boardHref } from './dashboard.ts';
import { goalSpaces } from './goals.ts';
import { boardKey, shownElsewhere } from '../shared/boards.ts';
import type { Project } from '../shared/types.ts';

// A sidebar count: a number, '' for none, or one that can be highlighted.
type Count = number | string | { n: number | string; alert: boolean };

export function renderSidebar() {
  const v = S.view;
  const open = openTasks();
  const rv = reviewItems();
  const count = (space: string, pid: string) => open.filter(t => t.space === space && t.projectId === pid).length || '';
  const active = (name: string, params: Record<string, string> = {}) => v.name === name && Object.entries(params).every(([k, x]) => v.params[k] === x) ? ' active' : '';
  const nav = (href: string, ic: string, label: string, cnt: Count = '', cls = '') => `<a class="nav-item${cls}" href="${href}"><span class="ic">${ic}</span><span class="label">${label}</span><span class="count${typeof cnt === 'object' && cnt.alert ? ' alert' : ''}">${typeof cnt === 'object' ? cnt.n : cnt}</span></a>`;
  const favs = S.projects.filter(p => p.favorite);
  // Boards are views, listed at the top (shared/boards.ts): the list in the user's primary Space,
  // or their own board and each family board.
  const boards = myBoards(), cur = v.name === 'today' ? boardOf(v.params) : undefined;

  let html = `
    <div class="sb-user"><span class="avatar">${esc((S.user?.name || '?')[0].toUpperCase())}</span><span class="name">${esc(S.user?.name || '')}</span>
      <button class="icon-btn" data-action="theme" title="Theme">${document.documentElement.dataset.theme === 'dark' ? icon.moon(16) : icon.sun(16)}</button>
      <a class="icon-btn" href="#/settings" title="Settings" aria-label="Settings">${icon.gear(16)}</a>
      ${S.auth === 'cloudflare' ? `<a class="icon-btn" href="/cdn-cgi/access/logout" title="Sign out">${icon.logout(16)}</a>` : ''}</div>
    <button class="nav-item add" data-action="quick-add" style="width:100%"><span class="ic">${icon.plus(20)}</span><span class="label">Add</span></button>
    ${nav('#/search', icon.search(), 'Search', '', active('search'))}
    ${boards.map(b => nav(boardHref(b), b.view === 'family' ? icon.people() : icon.today(), esc(boards.length > 1 ? b.title : 'Board'), '', cur && boardKey(cur) === boardKey(b) ? ' active' : '')).join('')}
    ${goalSpaces().map((s, _, all) => nav(`#/goals/${s.id}`, icon.star(18), all.length > 1 ? `Goals · ${esc(s.name)}` : 'Goals', '', active('goals', all.length > 1 ? { space: s.id } : {}))).join('')}
    ${nav('#/review', icon.inbox(), 'Review', { n: rv.inbox.length + rv.overdue.length + rv.ending.length || '', alert: rv.overdue.length > 0 }, active('review') || active('inbox'))}
    ${nav('#/upcoming', icon.upcoming(), 'Upcoming', '', active('upcoming'))}
    ${S.spaces.some(s => s.members.length > 1) ? nav('#/messages', icon.megaphone(), 'Messages', S.spaces.reduce((n, s) => n + (s.members.length > 1 ? showingNow(s).length : 0), 0) || '', active('messages')) : ''}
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
        <span class="label">${multiSpace() ? esc(sp.name) : 'My Projects'}</span>
        ${writable(sp.id) ? `<button class="hover-btn" data-action="add-project" data-space="${sp.id}" title="Add project">${icon.plus(16)}</button>` : ''}
        <button class="hover-btn chev${collapsed ? ' collapsed' : ''}" data-action="toggle" data-key="${key}" title="Collapse">${icon.chevron(16)}</button></div>`;
    if (!collapsed) {
      if (!shownElsewhere(sp.id, S.spaces)) html += nav(`#/plan/${sp.id}`, icon.repeat(), 'Plan', '', active('plan', { space: sp.id }));
      let hideBelow = null;
      for (const { p, depth, hasChildren } of treeOf(sp.id)) {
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

// A project link (sidebar, favorites, search results); a drop target for tasks.
export function projectItem(p: Project, depth: number, hasChildren: boolean, cnt: number | string, activeCls: string, collapsed?: boolean): string {
  return `<a class="nav-item proj-item${activeCls}" href="#/project/${p.space}/${p.id}" style="--indent:${depth * 25}px" data-drop-project="${p.space}/${p.id}">
    ${hasChildren ? `<button class="chev${collapsed ? ' collapsed' : ''}" data-action="toggle" data-key="p:${p.space}/${p.id}">${icon.chevron(14)}</button>` : ''}
    <span class="ic">${p.inbox ? icon.inbox() : hash(p.color, 17)}</span><span class="label">${esc(p.name)}</span><span class="count">${cnt}</span></a>`;
}
