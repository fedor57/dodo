// Client state, API access and shared helpers.
import { fromYmd, startOfDay, ymd, fmtDate } from '../lib/dates.js';
import { COLORS, byOrder, byUrgency, projectTree } from '../lib/model.js';

export const S = {
  user: null, github: false,
  spaces: [], projects: [], sections: [], tasks: [],
  view: { name: 'today', params: {} },
  filter: 'all', // Today/Upcoming filter: all | mine | space:<id> | person:<email>
  collapsed: JSON.parse(localStorage.getItem('dodo-collapsed') || '{}'), // sidebar + group collapse state
  listKeys: [], // task keys in the order shown in the current view (for prev/next in detail)
  issues: [],
  thread: null, // the open request in the Secretary view: {key, data, error}
  renames: {}, // old task/project key -> new key (ids are paths, so renames and moves change them)
};

export const saveCollapsed = () => localStorage.setItem('dodo-collapsed', JSON.stringify(S.collapsed));

// ---------- rendering hooks (set by app.js) ----------
export const hooks = { render: () => {} };
export const rerender = () => hooks.render();

// ---------- API ----------
export async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: method === 'GET' ? {} : { 'content-type': 'application/json' }, // the server requires JSON for every change
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error || `${res.status} ${res.statusText}`), { status: res.status });
  return json;
}

// ifChanged: ask with the last tag; returns false (and changes nothing) when nothing changed.
export async function loadState({ ifChanged = false } = {}) {
  const st = await api('GET', '/api/state' + (ifChanged && S.stateTag ? `?since=${encodeURIComponent(S.stateTag)}` : ''));
  S.loadedAt = Date.now();
  if (st.unchanged) return false;
  S.stateTag = st.tag;
  S.user = st.user;
  S.github = st.github;
  S.auth = st.auth;
  S.spaces = st.spaces.map(({ projects, sections, tasks, ...meta }) => meta);
  S.projects = st.spaces.flatMap(s => s.projects.map(p => ({ ...p, space: s.id })));
  S.sections = st.spaces.flatMap(s => s.sections.map(x => ({ ...x, space: s.id })));
  S.tasks = st.spaces.flatMap(s => s.tasks.map(t => ({ ...t, space: s.id })));
  return true;
}

// Run an optimistic change: apply locally, call the server, reconcile or roll back.
export async function mutate(apply, call, { quiet = false } = {}) {
  const snapshot = { tasks: S.tasks, projects: S.projects, sections: S.sections };
  S.tasks = S.tasks.map(t => ({ ...t }));
  S.projects = S.projects.map(p => ({ ...p }));
  S.sections = S.sections.map(x => ({ ...x }));
  apply?.();
  rerender();
  try {
    const res = await call();
    if (res?.renamed) S.renames[res.renamed.from] = res.renamed.to;
    if (!quiet) { await loadState(); rerender(); }
    return res;
  } catch (e) {
    Object.assign(S, snapshot);
    rerender();
    hooks.toast?.(e.message, { error: true });
    throw e;
  }
}

// ---------- lookups ----------
// Ids are repo paths ("projects/home/fix-sink"); a key is "<space>/<id>".
export const enc = encodeURIComponent;
export const splitKey = key => { const i = key.indexOf('/'); return [key.slice(0, i), key.slice(i + 1)]; };
export const tkey = t => `${t.space}/${t.id}`;
export const taskByKey = key => S.tasks.find(t => tkey(t) === key);
// Follow renames and moves of a key (see S.renames).
export const currentKey = key => { for (let i = 0; i < 10 && S.renames[key]; i++) key = S.renames[key]; return key; };
export const spaceOf = id => S.spaces.find(s => s.id === id);
export const projectOf = (space, id) => S.projects.find(p => p.space === space && p.id === id);
export const sectionOf = (space, id) => S.sections.find(x => x.space === space && x.id === id);
export const writable = space => spaceOf(space)?.role && spaceOf(space).role !== 'viewer';
export const multiSpace = () => S.spaces.length > 1;
export const openTasks = () => S.tasks.filter(t => !t.done);
export const childrenOf = t => S.tasks.filter(x => x.space === t.space && x.parentId === t.id).sort(byUrgency(todayStr()));
export const inboxOf = space => S.projects.find(p => p.space === space && p.inbox);
// The "home" Space: the first one the user owns (its Inbox is the sidebar Inbox).
export const homeSpace = () => (S.spaces.find(s => s.role === 'owner') || S.spaces.find(s => s.role !== 'viewer') || S.spaces[0])?.id;
export const treeOf = space => projectTree(S.projects.filter(p => p.space === space));
// Only known color names or hex values ever reach a style attribute (colors come from repo files).
export const colorOf = name => COLORS[name] || (/^#[0-9a-f]{3,8}$/i.test(name || '') ? name : COLORS.charcoal);
export const memberName = (space, email) => spaceOf(space)?.members.find(m => m.email === email)?.name || email;
// The people taking part in a task (emails); one shared done.
export const assignees = t => (Array.isArray(t.assignee) ? t.assignee : t.assignee ? [t.assignee] : []);

export function filterTasks(list) {
  const f = S.filter;
  if (f === 'mine') return list.filter(t => !assignees(t).length || assignees(t).includes(S.user.email));
  if (f.startsWith('space:')) return list.filter(t => t.space === f.slice(6));
  if (f.startsWith('person:')) return list.filter(t => assignees(t).includes(f.slice(7)));
  return list;
}

// ---------- dates ----------
export const today = () => startOfDay(new Date());
export const todayStr = () => ymd(today());
export const dayDiff = s => Math.round((fromYmd(s) - today()) / 864e5);

export function dateTone(s) {
  if (!s) return 'none';
  const diff = dayDiff(s);
  if (diff < 0) return 'overdue';
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  const t = today();
  const toSunday = (7 - t.getDay()) % 7; // days left in this (Mon-first) week
  if (diff <= toSunday) return 'week';
  if (diff <= toSunday + 7) return 'next';
  return 'later';
}
export { fmtDate };

// ---------- html ----------
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const safeUrl = u => (/^(https?:|mailto:|tel:)/i.test(u) ? u : '#');

// Inline markdown: [text](url), bare URLs, **bold**, *italic*, `code`. Input is raw text.
export function mdInline(text, { links = true } = {}) {
  let s = esc(text);
  const stash = [];
  const keep = html => `\u0000${stash.push(html) - 1}\u0000`;
  s = s.replace(/`([^`]+)`/g, (_, c) => keep(`<code>${c}</code>`));
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) => keep(links ? `<a href="${safeUrl(u)}" target="_blank" rel="noopener">${t}</a>` : `<u>${t}</u>`));
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, pre, u) => pre + keep(links ? `<a href="${u}" target="_blank" rel="noopener">${u.length > 60 ? u.slice(0, 57) + '…' : u}</a>` : u));
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[i]);
}

// Block markdown (descriptions): paragraphs, "- " lists, line breaks.
export function md(text) {
  return String(text || '').split(/\n{2,}/).map(block => {
    const lines = block.split('\n');
    if (lines.every(l => /^\s*[-*] /.test(l))) return '<ul>' + lines.map(l => `<li>${mdInline(l.replace(/^\s*[-*] /, ''))}</li>`).join('') + '</ul>';
    return `<p>${lines.map(l => mdInline(l)).join('<br>')}</p>`;
  }).join('');
}

// Plain first line of a description (for the task row).
export const firstLine = text => String(text || '').split('\n').find(l => l.trim())?.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') || '';

// ---------- icons (original, simple strokes) ----------
const svg = (d, size = 18, extra = '') => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
export const icon = {
  plus: (s = 18) => svg('<path d="M12 5v14M5 12h14"/>', s),
  search: (s = 18) => svg('<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>', s),
  inbox: (s = 18) => svg('<path d="M4 13l2.5-7h11L20 13v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M4 13h4.5l1 2h5l1-2H20"/>', s),
  today: (s = 18, n = new Date().getDate()) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 9h16"/><text x="12" y="17.5" text-anchor="middle" font-size="7.5" font-weight="700" fill="currentColor" stroke="none" font-family="-apple-system,system-ui,sans-serif">${n}</text></svg>`,
  upcoming: (s = 18) => svg('<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 9h16M8 3v4M16 3v4M8 13h2M12 13h2M16 13h0M8 16.5h2M12 16.5h2"/>', s),
  calendar: (s = 14) => svg('<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 9h16M8 3v4M16 3v4"/>', s),
  repeat: (s = 12) => svg('<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>', s),
  target: (s = 14) => svg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".8" fill="currentColor"/>', s),
  flag: (s = 16, fill = 'none') => svg(`<path d="M5 21V4M5 4h11l-2 4 2 4H5" fill="${fill}"/>`, s),
  check: (s = 12) => svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>', s, 'stroke-width="2.2"'),
  chevron: (s = 16) => svg('<path d="M6 9l6 6 6-6"/>', s),
  left: (s = 16) => svg('<path d="M15 6l-6 6 6 6"/>', s),
  right: (s = 16) => svg('<path d="M9 6l6 6-6 6"/>', s),
  up: (s = 16) => svg('<path d="M6 15l6-6 6 6"/>', s),
  down: (s = 16) => svg('<path d="M6 9l6 6 6-6"/>', s),
  close: (s = 18) => svg('<path d="M6 6l12 12M18 6L6 18"/>', s),
  more: (s = 18) => svg('<circle cx="6" cy="12" r="1" fill="currentColor"/><circle cx="12" cy="12" r="1" fill="currentColor"/><circle cx="18" cy="12" r="1" fill="currentColor"/>', s),
  menu: (s = 20) => svg('<path d="M4 7h16M4 12h16M4 17h16"/>', s),
  comment: (s = 12) => svg('<path d="M5 18l-1 3 4-2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9"/>', s),
  desc: (s = 12) => svg('<path d="M5 7h14M5 12h14M5 17h9"/>', s),
  subtasks: (s = 12) => svg('<circle cx="6" cy="6" r="2"/><circle cx="18" cy="18" r="2"/><path d="M6 8v6a4 4 0 0 0 4 4h6"/>', s),
  drag: (s = 14) => svg('<circle cx="9" cy="6" r="1" fill="currentColor"/><circle cx="15" cy="6" r="1" fill="currentColor"/><circle cx="9" cy="12" r="1" fill="currentColor"/><circle cx="15" cy="12" r="1" fill="currentColor"/><circle cx="9" cy="18" r="1" fill="currentColor"/><circle cx="15" cy="18" r="1" fill="currentColor"/>', s),
  edit: (s = 16) => svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>', s),
  trash: (s = 16) => svg('<path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/>', s),
  sun: (s = 16) => svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>', s),
  moon: (s = 16) => svg('<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>', s),
  sofa: (s = 16) => svg('<path d="M5 11V8a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v3"/><path d="M3 13a2 2 0 0 1 4 0v1h10v-1a2 2 0 0 1 4 0v4H3z"/><path d="M5 17v2M19 17v2"/>', s),
  arrowRight: (s = 16) => svg('<path d="M5 12h14M13 6l6 6-6 6"/>', s),
  warn: (s = 16) => svg('<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/>', s),
  ban: (s = 16) => svg('<circle cx="12" cy="12" r="8"/><path d="M6.5 6.5l11 11"/>', s),
  clock: (s = 14) => svg('<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>', s),
  message: (s = 18) => svg('<path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4z"/><path d="M8 9h8M8 12.5h5"/>', s),
  people: (s = 18) => svg('<circle cx="9" cy="8" r="3"/><path d="M3 19a6 6 0 0 1 12 0"/><circle cx="17" cy="9" r="2.5"/><path d="M15.5 14.2A5 5 0 0 1 21 19"/>', s),
  star: (s = 16) => svg('<path d="M12 4l2.4 5 5.6.7-4.1 3.8 1 5.5L12 16.4 7.1 19l1-5.5L4 9.7 9.6 9z"/>', s),
  link: (s = 16) => svg('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>', s),
  copy: (s = 16) => svg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>', s),
  person: (s = 16) => svg('<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>', s),
  section: (s = 14) => svg('<path d="M4 6h16M4 12h10M4 18h16"/>', s),
  logout: (s = 16) => svg('<path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4"/><path d="M10 8l-4 4 4 4M6 12h10"/>', s),
  sync: (s = 14) => svg('<path d="M20 12a8 8 0 0 1-14 5.3M4 12a8 8 0 0 1 14-5.3"/><path d="M18 3v4h-4M6 21v-4h4"/>', s),
};

export const hash = (color, size = 16) => `<span class="hash" style="color:${colorOf(color)};font-size:${size}px">#</span>`;
export const PRIORITY_NAMES = { 1: 'Priority 1', 2: 'Priority 2', 3: 'Priority 3', 4: 'Priority 4' };
export const priorityColor = p => `var(--p${p})`;
