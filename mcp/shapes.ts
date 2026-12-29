// What the agent sees and sends: the files' vocabulary (p1-p3, "YYYY-MM-DD HH:MM", section names)
// in place of the API's, and no empty fields.
import { splitSecId } from '../shared/ids.ts';
import type { Message, Priority, Renamed, Task } from '../shared/types.ts';

export const fail = (msg: string): never => { throw new Error(msg); };
export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e)); // all thrown here are Errors

/** A task as taskOut reads it: a full task, or what is left of one that moved away. */
export type TaskIn = Partial<Task> & { space: string; id: string; renamed?: Renamed };

const PRIO: Partial<Record<Priority, string>> = { 1: 'p1', 2: 'p2', 3: 'p3' };
export function priorityIn(v: unknown): number {
  if (v == null || v === '' || /^(none|p?4)$/i.test(String(v))) return 4;
  const m = /^p?([1-3])$/i.exec(String(v).trim());
  return m ? +m[1] : fail('priority must be p1, p2, p3 or none');
}
export function dateIn(v: unknown, what: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?$/.exec(String(v).trim());
  return m ? (m[2] ? `${m[1]}T${m[2]}` : m[1]) : fail(`${what} must be YYYY-MM-DD or YYYY-MM-DD HH:MM`);
}
export const dateOut = (d: string | null | undefined) => d && d.replace('T', ' ');
export const prune = <T extends Record<string, unknown>>(o: T): T => { for (const k of Object.keys(o)) if (o[k] == null || o[k] === '' || (Array.isArray(o[k]) && !o[k].length)) delete o[k]; return o; };

// A task as the agent sees it: the file's vocabulary, no empty fields.
export function taskOut(t: TaskIn, { full = false } = {}) {
  return prune({
    space: t.space, id: t.id, title: t.title,
    due: dateOut(t.due?.date), repeat: t.due?.recurring ? t.due.string : undefined, deadline: t.deadline,
    priority: t.priority && PRIO[t.priority], size: t.size, project: t.projectId, section: t.sectionId ? splitSecId(t.sectionId)?.name ?? t.sectionId : undefined,
    parent: t.parentId, who: t.who, remind: t.remind, remind_at: t.remindAt, source: t.source?.url || t.source?.type, done: t.done,
    name: t.name, at: t.at, cadence: t.cadence, aim: t.aim, days: t.days, slot: t.slot, effort: t.effort, rotate: t.rotate, until: t.until,
    notes: full ? t.description : (t.description?.length ?? 0) > 200 ? t.description?.slice(0, 200) + '…' : t.description,
    comments: full ? t.comments?.map(c => `${c.author}, ${dateOut(c.postedAt)}: ${c.text}`) : t.comments?.length || undefined,
    ticks: full && t.ticks ? { count: t.ticks.count, last: t.ticks.last.map(x => ({ occurrence: dateOut(x.due), done: x.at })) } : undefined,
    created: full ? t.created : undefined, updated: full ? t.updated : undefined,
    renamed: t.renamed,
  });
}

// A request message as the agent sees it.
export function messageOut(m: Message) {
  const f = m.from || {};
  const who = f.name ? `${f.name}${f.email ? ` <${f.email}>` : ''}` : f.login ? `GitHub user ${f.login}` : f.email || 'unknown';
  return prune({
    from: m.as === 'secretary' ? `secretary (${f.client || 'agent'}, for ${f.name || f.email})` : who,
    role: m.as === 'person' ? f.role || 'not a member' : undefined,
    trusted: m.as === 'person' ? m.trusted : undefined,
    at: dateOut(m.at?.slice(0, 16)), text: m.text,
  });
}
