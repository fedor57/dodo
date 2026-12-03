// Client state, API access and shared helpers.
import { fromYmd, startOfDay, ymd, fmtDate } from '../lib/dates.ts';
import { COLORS, byOrder, byUrgency, projectTree } from '../lib/model.ts';
import type { Priority, Task, Project, Section, SpaceState, Issue, IssueDetail, StateResponse, Renamed } from '../lib/types.ts';

/** A Space as kept in S.spaces: its projects, sections and tasks live in the flat lists. */
export type SpaceMeta = Omit<SpaceState, 'projects' | 'sections' | 'tasks'>;

// Route parameters (from the hash); list views may carry ?from= (Upcoming) or ?q= (Search).
export interface ViewParams { space?: string; id?: string; from?: string; q?: string; [k: string]: string | undefined }
export type View =
  | { name: 'project' | 'task'; params: ViewParams & { space: string; id: string } }
  | { name: 'space'; params: ViewParams & { space: string } }
  | { name: 'today' | 'inbox' | 'upcoming' | 'search' | 'secretary' | 'problems'; params: ViewParams };

export type Filter = 'all' | 'mine' | `space:${string}` | `person:${string}`;

/** The open request in the Secretary view. */
export interface Thread { key: string; data: IssueDetail | null; error?: string }

export interface State {
  user: { email: string; name: string } | null;
  github: boolean;
  auth?: string;
  stateTag?: string;
  loadedAt?: number; // ms, last /api/state answer
  returnHash?: string; // where closing a task opened by link goes back to
  spaces: SpaceMeta[]; projects: Project[]; sections: Section[]; tasks: Task[];
  view: View;
  filter: Filter;
  collapsed: Record<string, boolean>;
  listKeys: string[];
  issues: Issue[];
  thread: Thread | null;
  renames: Record<string, string>;
}

/** Errors thrown by api(): the HTTP status when the server answered. */
export type ApiError = Error & { status?: number };

export const S: State = {
  user: null, github: false,
  spaces: [], projects: [], sections: [], tasks: [],
  view: { name: 'today', params: {} },
  filter: 'all', // Today/Upcoming filter: all | mine | space:<id> | person:<email>
  collapsed: JSON.parse(localStorage.getItem('dodo-collapsed') || '{}') as Record<string, boolean>, // sidebar + group collapse state
  listKeys: [], // task keys in the order shown in the current view (for prev/next in detail)
  issues: [],
  thread: null, // the open request in the Secretary view: {key, data, error}
  renames: {}, // old task/project key -> new key (ids are paths, so renames and moves change them)
};

export const saveCollapsed = () => localStorage.setItem('dodo-collapsed', JSON.stringify(S.collapsed));

// ---------- rendering hooks (set by app.js) ----------
export const hooks: { render: () => void; toast?: (message: string, opts?: { error?: boolean }) => void } = { render: () => {} };
export const rerender = () => hooks.render();

// ---------- API ----------
// T: the shape the caller expects back (the server's JSON is not checked).
export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: method === 'GET' ? {} : { 'content-type': 'application/json' }, // the server requires JSON for every change
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json: unknown = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((json as { error?: string }).error || `${res.status} ${res.statusText}`), { status: res.status });
  return json as T;
}

// ifChanged: ask with the last tag; returns false (and changes nothing) when nothing changed.
export async function loadState({ ifChanged = false }: { ifChanged?: boolean } = {}): Promise<boolean> {
  const st = await api<StateResponse>('GET', '/api/state' + (ifChanged && S.stateTag ? `?since=${encodeURIComponent(S.stateTag)}` : ''));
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
export async function mutate<T>(apply: (() => void) | null, call: () => Promise<T>, { quiet = false }: { quiet?: boolean } = {}): Promise<T> {
  const snapshot = { tasks: S.tasks, projects: S.projects, sections: S.sections };
  S.tasks = S.tasks.map(t => ({ ...t }));
  S.projects = S.projects.map(p => ({ ...p }));
  S.sections = S.sections.map(x => ({ ...x }));
  apply?.();
  rerender();
  try {
    const res = await call();
    const renamed = (res as { renamed?: Renamed } | null | undefined)?.renamed; // task and project changes report renames
    if (renamed) S.renames[renamed.from] = renamed.to;
    if (!quiet) { await loadState(); rerender(); }
    return res;
  } catch (e) {
    Object.assign(S, snapshot);
    rerender();
    hooks.toast?.((e as Error).message, { error: true });
    throw e;
  }
}

// ---------- lookups ----------
// Ids are repo paths ("projects/home/fix-sink"); a key is "<space>/<id>".
export const enc = encodeURIComponent;
export const splitKey = (key: string): [string, string] => { const i = key.indexOf('/'); return [key.slice(0, i), key.slice(i + 1)]; };
export const tkey = (t: { space: string; id: string }) => `${t.space}/${t.id}`;
export const taskByKey = (key: string) => S.tasks.find(t => tkey(t) === key);
// Follow renames and moves of a key (see S.renames).
export const currentKey = (key: string) => { for (let i = 0; i < 10 && S.renames[key]; i++) key = S.renames[key]; return key; };
export const spaceOf = (id: string) => S.spaces.find(s => s.id === id);
export const projectOf = (space: string, id: string | undefined) => S.projects.find(p => p.space === space && p.id === id);
export const sectionOf = (space: string, id: string) => S.sections.find(x => x.space === space && x.id === id);
export const writable = (space: string) => { const role = spaceOf(space)?.role; return role && role !== 'viewer'; };
export const multiSpace = () => S.spaces.length > 1;
export const openTasks = () => S.tasks.filter(t => !t.done);
export const childrenOf = (t: Task) => S.tasks.filter(x => x.space === t.space && x.parentId === t.id).sort(byUrgency(todayStr()));
export const inboxOf = (space: string) => S.projects.find(p => p.space === space && p.inbox);
// The "home" Space: the first one the user owns (its Inbox is the sidebar Inbox).
export const homeSpace = () => (S.spaces.find(s => s.role === 'owner') || S.spaces.find(s => s.role !== 'viewer') || S.spaces[0])?.id;
export const treeOf = (space: string) => projectTree(S.projects.filter(p => p.space === space));
// Only known color names or hex values ever reach a style attribute (colors come from repo files).
export const colorOf = (name: string | undefined): string => (name && Object.hasOwn(COLORS, name) ? COLORS[name] : undefined) || (/^#[0-9a-f]{3,8}$/i.test(name || '') ? name ?? '' : COLORS.charcoal);
export const memberName = (space: string, email: string) => spaceOf(space)?.members.find(m => m.email === email)?.name || email;
// The people taking part in a task (emails); one shared done. (Optimistic stand-ins may lack the field.)
export const assignees = (t: { assignee?: string | string[] | null }): string[] => (Array.isArray(t.assignee) ? t.assignee : t.assignee ? [t.assignee] : []);

export function filterTasks<T extends Task>(list: T[]): T[] {
  const f = S.filter;
  if (f === 'mine') {
    if (!S.user) throw new Error('not signed in');
    const { email } = S.user;
    return list.filter(t => !assignees(t).length || assignees(t).includes(email));
  }
  if (f.startsWith('space:')) return list.filter(t => t.space === f.slice(6));
  if (f.startsWith('person:')) return list.filter(t => assignees(t).includes(f.slice(7)));
  return list;
}

// ---------- dates ----------
export const today = () => startOfDay(new Date());
export const todayStr = () => ymd(today());
export const dayDiff = (s: string) => Math.round((fromYmd(s).getTime() - today().getTime()) / 864e5);

export type DateTone = 'none' | 'overdue' | 'today' | 'tomorrow' | 'week' | 'next' | 'later';
export function dateTone(s: string | null | undefined): DateTone {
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
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);

const safeUrl = (u: string) => (/^(https?:|mailto:|tel:)/i.test(u) ? u : '#');

// Inline markdown: [text](url), bare URLs, **bold**, *italic*, `code`. Input is raw text.
export function mdInline(text: string, { links = true }: { links?: boolean } = {}): string {
  let s = esc(text);
  const stash: string[] = [];
  const keep = (html: string) => `\u0000${stash.push(html) - 1}\u0000`;
  s = s.replace(/`([^`]+)`/g, (_, c: string) => keep(`<code>${c}</code>`));
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t: string, u: string) => keep(links ? `<a href="${safeUrl(u)}" target="_blank" rel="noopener">${t}</a>` : `<u>${t}</u>`));
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, pre: string, u: string) => pre + keep(links ? `<a href="${u}" target="_blank" rel="noopener">${u.length > 60 ? u.slice(0, 57) + '…' : u}</a>` : u));
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => stash[Number(i)]);
}

// Block markdown (descriptions): paragraphs, "- " lists, line breaks.
export function md(text: string | null | undefined): string {
  return String(text || '').split(/\n{2,}/).map(block => {
    const lines = block.split('\n');
    if (lines.every(l => /^\s*[-*] /.test(l))) return '<ul>' + lines.map(l => `<li>${mdInline(l.replace(/^\s*[-*] /, ''))}</li>`).join('') + '</ul>';
    return `<p>${lines.map(l => mdInline(l)).join('<br>')}</p>`;
  }).join('');
}

// Plain first line of a description (for the task row).
export const firstLine = (text: string | null | undefined) => String(text || '').split('\n').find(l => l.trim())?.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') || '';

// ---------- icons (original, simple strokes) ----------
const svg = (d: string, size = 18, extra = '') => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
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

export const hash = (color: string | undefined, size = 16) => `<span class="hash" style="color:${colorOf(color)};font-size:${size}px">#</span>`;
export const PRIORITY_NAMES: Record<Priority, string> = { 1: 'Priority 1', 2: 'Priority 2', 3: 'Priority 3', 4: 'Priority 4' };
export const priorityColor = (p: number) => `var(--p${p})`;
