// The API's view of a Space (shared/types.ts), built from the in-memory model (server/types.ts).
// Ids are repo paths; a section id is "<project path>#<section name>" (shared/ids.ts).
import fs from 'node:fs/promises';
import path from 'node:path';
import { stampToIso, localStamp } from '../format.ts';
import { doneStamp, projectAt, taskAt, todayIn } from '../engine.ts';
import { goalLinks } from '../goals.ts';
import { asMessage } from '../messages.ts';
import { periodKind, weekOf } from '../../shared/rhythm.ts';
import { addDays, ymd } from '../../shared/dates.ts';
import { spaceConventions } from '../requests.ts';
import { secId } from '../../shared/ids.ts';
import { isMemberNamed, parseSize } from '../../shared/model.ts';
import { boardDefs } from '../../shared/boards.ts';
import type * as ApiT from '../../shared/types.ts';
import type { Space } from '../store.ts';
import type { EventFile, MessageFile, People, PlanFile, Project, Task } from '../types.ts';

// The file names people by member name (or email); the API uses emails.
export const memberEmail = (s: Space, who: string | null | undefined): string | null => {
  if (!who) return null;
  const m = s.data.space.members.find(m => isMemberNamed(m, who));
  return m ? m.email : who;
};
export const memberLabel = (s: Space, email: unknown): string | null => {
  const m = email ? s.data.space.members.find(m => m.email?.toLowerCase() === String(email).toLowerCase()) : undefined;
  return m ? (s.data.space.members.filter(x => x.name === m.name).length > 1 ? m.email : m.name) : (email as string | null) || null;
};
export const apiPeople = (s: Space, p: People | null): ApiT.People | null => (p === 'all' || p === null ? p : p.map(w => memberEmail(s, w)!));
/** Does a record concern the member with this email? Everyone ('all') and not decided (null) do. */
export const concerns = (s: Space, p: People | null, email: string): boolean =>
  p === null || p === 'all' || p.some(w => memberEmail(s, w)?.toLowerCase() === email.toLowerCase());
// `source` is a URL or a word ("Todoist", "dodo:personal/inbox/x").
export const apiSource = (src: string | null): ApiT.Source | null => (!src ? null : /^https?:\/\//.test(src) ? { type: 'link', url: src } : { type: src });

/** How many completed occurrences the app gets with a task. */
const LAST_TICKS = 10;
export const apiTask = (s: Space, t: Task): ApiT.Task => ({
  space: s.id, id: t.path, title: t.title, description: t.description,
  projectId: t.project, sectionId: t.section ? secId(t.project, t.section) : null, parentId: t.parent,
  priority: t.priority, size: parseSize(t.size),
  due: t.due ? { date: t.due, string: t.repeat || '', recurring: !!t.repeat } : null,
  deadline: t.deadline || null, who: apiPeople(s, t.who), remind: t.remind.map(n => memberEmail(s, n)!), remindAt: t.remindAt, source: apiSource(t.source),
  name: t.name, at: t.at, cadence: t.cadence, aim: t.aim, days: t.days, slot: t.slot, effort: t.effort, rotate: t.rotate, until: t.until,
  comments: t.comments.map(c => ({ author: c.author, postedAt: c.at, text: c.text })),
  ...(t.ticks.length ? { ticks: { count: t.ticks.length, last: t.ticks.slice(-LAST_TICKS).toReversed() } } : {}),
  done: t.done ? stampToIso(doneStamp(s.data, t), s.data.space.timezone) : null, created: t.created || null, updated: t.updated || null,
});
// Rank of a project among its siblings: position in the parent's `order` list (null = unlisted).
export const rankOf = (s: Space, p: Project): number | null => {
  const list = p.parent ? projectAt(s.data, p.parent)?.order || [] : s.data.space.order;
  const i = list.indexOf(p.path.slice(p.path.lastIndexOf('/') + 1));
  return i < 0 ? null : i + 1;
};
export const apiProject = (s: Space, p: Project): ApiT.Project => ({
  space: s.id, id: p.path, name: p.title, color: p.color, parentId: p.parent, order: p.inbox ? 0 : rankOf(s, p),
  favorite: p.favorite, collapsed: p.collapsed, ...(p.inbox ? { inbox: true } : {}), description: p.description,
});
export const apiSections = (s: Space, p: Project): ApiT.Section[] => p.sections.map((name, i) => ({
  space: s.id, id: secId(p.path, name), name, projectId: p.path, order: i + 1, collapsed: p.collapsed_sections.includes(name),
}));
/** A task after a change, by its new path; `renamed` when the path moved from `from`. */
export const taskOut = (s: Space, path: string, from?: string): ApiT.TaskResult => {
  const t = taskAt(s.data, path);
  return t ? { ...apiTask(s, t), ...(from && from !== path ? { renamed: { from: `${s.id}/${from}`, to: `${s.id}/${path}` } } : {}) } : { space: s.id, id: path };
};

export const apiPlan = (s: Space, p: PlanFile): ApiT.Plan => ({
  space: s.id, period: p.period, kind: periodKind(p.period)!, exists: s.data.plans.has(p.period),
  status: p.status, note: p.note, days: p.days, planned: p.planned, goals: p.goals, review: p.review,
  comments: p.comments.map(c => ({ author: c.author, postedAt: c.at, text: c.text })),
});

/** A calendar event: who as emails, like tasks. */
export const apiEvent = (s: Space, e: EventFile): ApiT.CalEvent => ({
  path: e.path, calendar: e.calendar, title: e.title, name: e.name, who: apiPeople(s, e.who), start: e.start, end: e.end,
  repeat: e.repeat, except: e.except, location: e.location, url: e.url,
});

/** A message: who as emails, like tasks. */
export const apiMessage = (s: Space, m: MessageFile): ApiT.BoardMessage => ({ ...asMessage(s.id, m), who: apiPeople(s, m.who) });
export const messagesOut = (s: Space): ApiT.BoardMessage[] => [...s.data.messages.values()].map(m => apiMessage(s, m));

/** The boards defined in a Space (shared/boards.ts). */
export const boardsOf = (s: Space): ApiT.BoardDef[] =>
  boardDefs(s.id, s.data.space.name, s.data.space.members.length > 1, [...s.data.boards.values()].sort((a, b) => a.name.localeCompare(b.name)));

/** Everything the app shows of a Space; done tasks only from the last 14 days. */
export function stateOf(s: Space, role: ApiT.Role): ApiT.SpaceState {
  const cutoff = localStamp(s.data.space.timezone, new Date(Date.now() - 14 * 864e5));
  const d = s.data;
  return {
    id: s.id, role, repo: s.repo, version: s.version,
    name: d.space.name, color: d.space.color, timezone: d.space.timezone,
    plan: d.space.plan, goals: d.space.goals, goalList: goalLinks(d), boards: boardsOf(s), boardList: d.space.boards, slots: d.space.slots, slotsWeekend: d.space.slots_weekend,
    members: d.space.members.map(m => ({ email: m.email, name: m.name, role: m.role })),
    projects: d.projects.map(p => apiProject(s, p)),
    sections: d.projects.flatMap(p => apiSections(s, p)),
    tasks: d.tasks.filter(t => !t.done || doneStamp(d, t)! > cutoff).map(t => apiTask(s, t)),
    plans: [-7, 0, 7].map(n => weekOf(ymd(addDays(todayIn(d.space.timezone), n)))).flatMap(w => (d.plans.has(w) ? [apiPlan(s, d.plans.get(w)!)] : [])),
    messages: messagesOut(s),
    events: [...d.events.values()].map(e => apiEvent(s, e)),
    sync: { error: s.sync.error, pending: s.sync.pending, lastPull: s.sync.lastPull },
    problems: s.problems,
  };
}

/** The Space's own conventions for agents, from its AGENTS.md (null when it has none). */
export async function conventionsOf(s: Space): Promise<string | null> {
  return spaceConventions(await fs.readFile(path.join(s.dir, 'AGENTS.md'), 'utf8').catch(() => ''));
}
