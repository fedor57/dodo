// Client state: S, its types, and lookups over it.
import { MON_SHORT, fromYmd, startOfDay, ymd, fmtDate } from '../shared/dates.ts';
import { byUrgency, projectTree } from '../shared/model.ts';
import type { Task, Project, Section, SpaceState, Issue, IssueDetail, AssistantInfo, Due, People, RemindersInfo } from '../shared/types.ts';
import { remindMoment, REMIND_DEFAULTS, type RemindFields } from '../shared/reminders.ts';

/** A Space as kept in S.spaces: its projects, sections and tasks live in the flat lists. */
export type SpaceMeta = Omit<SpaceState, 'projects' | 'sections' | 'tasks'>;

// Route parameters (from the hash); list views may carry ?from= (Upcoming) or ?q= (Search).
export interface ViewParams { space?: string; id?: string; from?: string; q?: string; [k: string]: string | undefined }
export type View =
  | { name: 'project'; params: ViewParams & { space: string; id: string } }
  | { name: 'plan'; params: ViewParams & { space: string } }
  | { name: 'task' | 'goal' | 'event' | 'message'; params: ViewParams & { space: string; id: string } }
  | { name: 'today' | 'inbox' | 'upcoming' | 'search' | 'secretary' | 'problems' | 'review' | 'week' | 'messages' | 'settings' | 'goals'; params: ViewParams };

export type Filter = 'all' | 'mine' | `space:${string}` | `person:${string}`;

/** The open request in the Secretary view. */
export interface Thread { key: string; data: IssueDetail | null; error?: string }

export interface State {
  user: { email: string; name: string } | null;
  github: boolean;
  auth?: string;
  stateTag?: string;
  loadedAt?: number; // ms, last /api/state answer
  returnHash?: string; // the address of the page in view, also while a dialog over it has its own (ui/address.ts)
  spaces: SpaceMeta[]; projects: Project[]; sections: Section[]; tasks: Task[];
  view: View;
  filter: Filter;
  collapsed: Record<string, boolean>;
  listKeys: string[];
  issues: Issue[];
  /** the last closed requests (loaded on the Secretary page, and while `watching`) */
  done: Issue[];
  /** requests sent from the open add dialog, which shows how they are doing ("<space>/<number>") */
  watching: Set<string>;
  /** the user's own assistant that dodo wakes; null: not loaded yet */
  assistant: AssistantInfo | null;
  thread: Thread | null;
  renames: Record<string, string>;
  /** who can get reminders through Google Tasks, and their default times */
  reminders: RemindersInfo;
}

/** A task with a due date. */
export type Dated = Task & { due: Due };

export const S: State = {
  user: null, github: false,
  spaces: [], projects: [], sections: [], tasks: [],
  view: { name: 'today', params: {} },
  filter: 'all', // Today/Upcoming filter: all | mine | space:<id> | person:<email>
  collapsed: JSON.parse(localStorage.getItem('dodo-collapsed') || '{}') as Record<string, boolean>, // sidebar + group collapse state
  listKeys: [], // task keys in the order shown in the current view (for prev/next in detail)
  issues: [], done: [], watching: new Set(), assistant: null,
  thread: null, // the open request in the Secretary view: {key, data, error}
  renames: {}, // old task/project key -> new key (ids are paths, so renames and moves change them)
  reminders: { on: false, people: {} },
};

export const saveCollapsed = () => localStorage.setItem('dodo-collapsed', JSON.stringify(S.collapsed));

// ---------- rendering hooks (set by app.ts) ----------
export const hooks: { render: () => void; toast?: (message: string, opts?: { error?: boolean }) => void } = { render: () => {} };
export const rerender = () => hooks.render();
/** Open dialogs that show live data: called after every render. */
export const afterRender = new Set<() => void>();

// ---------- lookups ----------
// Ids are repo paths ("projects/home/fix-sink"); a key is "<space>/<id>".
export const enc = encodeURIComponent;
export const splitKey = (key: string): [string, string] => { const i = key.indexOf('/'); return [key.slice(0, i), key.slice(i + 1)]; };
export const tkey = (t: { space: string; id: string }) => `${t.space}/${t.id}`;
export const taskByKey = (key: string) => S.tasks.find(t => tkey(t) === key);
// Follow renames and moves of a key (see S.renames).
/** A goal as the state has it: its links, no marks. */
export const goalsOf = (space: string) => S.spaces.find(s => s.id === space)?.goalList ?? [];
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
export const memberName = (space: string, email: string) => spaceOf(space)?.members.find(m => m.email === email)?.name || email;
// Who a task concerns: the members named (emails), or everyone: 'all' (decided) or null (not decided
// yet, shown as everyone). One shared done. (Optimistic stand-ins may lack the field.)
export const named = (t: { who?: People | null }): string[] => (Array.isArray(t.who) ? t.who : []);
export const forEveryone = (t: { who?: People | null }): boolean => !Array.isArray(t.who);
export const concerns = (t: { who?: People | null }, email: string): boolean => forEveryone(t) || named(t).includes(email);

export function filterTasks<T extends Task>(list: T[]): T[] {
  const f = S.filter;
  if (f === 'mine') {
    if (!S.user) throw new Error('not signed in');
    const { email } = S.user;
    return list.filter(t => concerns(t, email));
  }
  if (f.startsWith('space:')) return list.filter(t => t.space === f.slice(6));
  if (f.startsWith('person:')) return list.filter(t => concerns(t, f.slice(7)));
  return list;
}

export const problemCount = () => S.spaces.reduce((n, s) => n + (s.problems?.length || 0), 0);

// ---------- dates ----------
export const today = () => startOfDay(new Date());
export const todayStr = () => ymd(today());
/** "Mon 28 Dec", with the time when it has one and the year when it is another. */
export function occurrenceLabel(due: string): string {
  const d = fromYmd(due.slice(0, 10));
  return `${d.toLocaleDateString('en-GB', { weekday: 'short' })} ${d.getDate()} ${MON_SHORT[d.getMonth()]}${due.slice(0, 4) === todayStr().slice(0, 4) ? '' : ` ${due.slice(0, 4)}`}${due.length > 10 ? ` ${due.slice(11)}` : ''}`;
}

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

// ---------- reminders (Google Tasks) ----------
/** The Space's members who can get a reminder: those with Google Tasks connected. */
export const remindable = (space: string): SpaceState['members'] =>
  S.reminders.on ? (spaceOf(space)?.members ?? []).filter(m => m.email.toLowerCase() in S.reminders.people) : [];
/** When a person's push comes for these fields, as the app shows it ("Monday 09:00"); '' with no date. */
export function remindLabel(space: string, f: RemindFields, email?: string): string {
  const sp = spaceOf(space);
  if (!sp) return '';
  const m = remindMoment(f, { slots: sp.slots, slotsWeekend: sp.slotsWeekend }, (email && S.reminders.people[email.toLowerCase()]) || REMIND_DEFAULTS);
  return m ? fmtDate(m.replace(' ', 'T')) : '';
}
