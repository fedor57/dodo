// What the tools share: the dodo API as the signed-in person, and the lookups and argument
// conversions on top of it (Spaces and projects by id or name, tool arguments -> task fields).
import { isMemberNamed } from '../shared/model.ts';
import { secId } from '../shared/ids.ts';
import { dateIn, dateOut, fail, priorityIn } from './shapes.ts';
import type { BodyOf, Endpoint, Project, ResponseOf, SpaceInfo, Task, TaskFields, UrlOf } from '../shared/types.ts';
import type { RequestArg, TaskFieldArgs } from './schema.ts';

/** Calls the dodo API as the signed-in person: endpoint is the route ("PATCH /api/tasks/:space/:id",
 * see Endpoints in shared/types.ts), url the path with its parameters filled in (and a query).
 * Resolves to the endpoint's response, taken on trust; throws on errors. */
export type Api = <K extends Endpoint>(endpoint: K, url: UrlOf<K>, body?: BodyOf<K>) => Promise<ResponseOf<K>>;

export const enc = encodeURIComponent; // ids contain slashes: one encoded path segment
export const q = encodeURIComponent;

export type McpContext = ReturnType<typeof createContext>;

export function createContext(api: Api) {
  const taskUrl = (space: string, id: string): `/api/tasks/${string}/${string}` => `/api/tasks/${q(space)}/${enc(id)}`;
  const issueUrl = (space: string, n: unknown): `/api/issues/${string}/${string}` => `/api/issues/${q(space)}/${Number(n) || fail('number must be an issue number')}`;
  const withRequest = <B extends object>(a: RequestArg, body: B): B & RequestArg => (a.request != null ? { ...body, request: a.request } : body);

  async function spaces() { return api('GET /api/spaces', '/api/spaces'); }
  async function spaceFor(id?: string): Promise<SpaceInfo> {
    const list = await spaces();
    if (!id) return list.find(s => s.role !== 'viewer') || list[0] || fail('no Space is visible to this token');
    return list.find(s => s.id === id || s.name.toLowerCase() === String(id).toLowerCase()) || fail(`no such space: ${id} (have: ${list.map(s => s.id).join(', ')})`);
  }

  // A project by id ("projects/money", "inbox") or by name (case-insensitive).
  // (Callers check ref first: given one, the result is a project.)
  async function resolveProject(space: string, ref: string): Promise<Project>;
  async function resolveProject(space: string, ref: string | null | undefined): Promise<Project | null> {
    if (!ref) return null;
    const list = await api('GET /api/projects', `/api/projects?space=${q(space)}`);
    const r = String(ref).trim().replace(/^#/, '');
    const hit = list.find(p => p.id === r) || list.find(p => p.name.toLowerCase() === r.toLowerCase()) || list.find(p => p.id.endsWith('/' + r));
    return hit || fail(`no such project in ${space}: ${ref}`);
  }

  // Tool arguments -> dodo API fields.
  async function fieldsIn(space: string, a: TaskFieldArgs & RequestArg, current: Task | null = null): Promise<TaskFields & RequestArg> {
    const f: TaskFields = {};
    if (a.title !== undefined) f.title = a.title;
    if (a.notes !== undefined) f.description = a.notes ?? '';
    if (a.priority !== undefined) f.priority = priorityIn(a.priority);
    if (a.deadline !== undefined) f.deadline = a.deadline ? dateIn(a.deadline, 'deadline').slice(0, 10) : null;
    if (a.due !== undefined || a.repeat !== undefined) {
      const due = a.due !== undefined ? a.due : dateOut(current?.due?.date);
      const repeat = a.repeat !== undefined ? a.repeat : due && current?.due?.recurring ? current.due.string : null; // no due, no repeat
      if (!due && repeat) fail('repeat needs a due date (the current occurrence)');
      f.due = due ? { date: dateIn(due, 'due'), string: repeat || '', recurring: !!repeat } : null;
    }
    if (a.project !== undefined) f.projectId = a.project ? (await resolveProject(space, a.project)).id : 'inbox';
    if (a.section !== undefined) {
      const project = f.projectId || current?.projectId || 'inbox';
      f.sectionId = a.section ? secId(project, a.section) : null;
    }
    if (a.parent !== undefined) f.parentId = a.parent || null;
    if (a.who !== undefined) {
      const list: string[] = Array.isArray(a.who) ? a.who : a.who ? [a.who] : [];
      const sp = list.length ? (await spaces()).find(s => s.id === space) : null;
      f.who = list.some(x => String(x).toLowerCase() === 'all') ? 'all' : list.map(x => {
        const m = sp?.members.find(m => isMemberNamed(m, String(x)));
        return m ? m.email : fail(`${x} is not a member of ${space} (members: ${sp?.members.map(m => m.name || m.email).join(', ')})`);
      });
    }
    if (a.remind !== undefined) {
      const list: string[] = Array.isArray(a.remind) ? a.remind : a.remind ? [a.remind] : [];
      const sp = list.length ? (await spaces()).find(s => s.id === space) : null;
      f.remind = list.map(x => {
        const m = sp?.members.find(m => isMemberNamed(m, String(x)));
        return m ? m.email : fail(`remind: ${x} is not a member of ${space} (members: ${sp?.members.map(m => m.name || m.email).join(', ')})`);
      });
    }
    if (a.remind_at !== undefined) f.remindAt = a.remind_at ? String(a.remind_at).trim() : null;
    for (const k of ['name', 'at', 'cadence', 'aim', 'slot', 'effort', 'rotate', 'size'] as const) if (a[k] !== undefined) f[k] = a[k] || null;
    if (a.until !== undefined) f.until = a.until ? dateIn(a.until, 'until').slice(0, 10) : null;
    if (a.days !== undefined) f.days = a.days || [];
    if (a.source !== undefined) f.source = a.source || null;
    return withRequest(a, f);
  }

  return { api, taskUrl, issueUrl, withRequest, spaces, spaceFor, resolveProject, fieldsIn };
}
