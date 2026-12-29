// Task, project and section operations on a v3 Space. Ids are repo paths: a task is its file
// path without ".yaml", a project its folder. Every function works inside one change (tx) and
// returns the new path of the item it changed. Files hold content only: no ids, no order
// numbers, no bookkeeping dates (git has those).
import { fail } from './errors.ts';
import { serializeProject, serializeSpace, projectReadme, slugify, localStamp } from './format.ts';
import { parseTask, serializeTask, sortTicks } from './kinds/task.ts';
import { archivedPath, mergeFolder, mergeTask, moveArchived, projectOfHome } from './archive.ts';
import { nextDueDate, fromYmd, ymd, addDays } from '../shared/dates.ts';
import type { Priority } from '../shared/types.ts';
import type { Tx } from './store.ts';
import type { Project, ProjectFile, SpaceData, Task, TaskFile, Tick } from './types.ts';

const dirOf = (p: string): string => p.slice(0, p.lastIndexOf('/'));
const baseOf = (p: string): string => p.slice(p.lastIndexOf('/') + 1);
const under = (p: string, root: string): boolean => p === root || p.startsWith(root + '/');

export const taskAt = (data: SpaceData, p: string): Task | undefined => data.tasks.find(t => t.path === p);
export const projectAt = (data: SpaceData, p: string): Project | undefined => data.projects.find(x => x.path === p);
export const findTask = (data: SpaceData, p: string): Task => taskAt(data, p) || fail(404, archivedPath(p) ? 'This task is in the archive: reopen it first' : 'No such task');
export const findProject = (data: SpaceData, p: string): Project => projectAt(data, p) || fail(404, 'No such project');
export const subtasksOf = (data: SpaceData, p: string): Task[] => data.tasks.filter(t => t.path.startsWith(p + '/'));
const copy = <T>(x: T): T => structuredClone(x);

export function todayIn(tz: string): Date {
  try {
    return fromYmd(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
  } catch { return fromYmd(ymd(new Date())); }
}

const stamp = (data: SpaceData): string => localStamp(data.space.timezone);
// A task file as written after an edit by dodo: an imported `updated` no longer applies.
const writeTask = (tx: Tx, t: TaskFile): Promise<void> => tx.write(t.path + '.yaml', serializeTask({ ...t, updatedFile: null }));

// ---------- tasks ----------
const TASK_FIELDS = [
  'title', 'name', 'description', 'priority', 'size', 'due', 'repeat', 'deadline', 'who', 'source', 'section',
  'at', 'cadence', 'aim', 'days', 'slot', 'effort', 'rotate', 'until', 'remind', 'remindAt',
] as const;
type TaskField = typeof TASK_FIELDS[number];

/** Task fields as the engine takes them (checked by the caller), plus where the task goes. */
export type TaskPatch = Partial<Pick<TaskFile, TaskField>> & { project?: string; parent?: string | null };
/** Copy the fields present in `from` (own keys, as `in` would see them) onto `to`. */
const assignFields = (to: TaskFile, from: TaskPatch, present: (k: TaskField) => boolean): void => {
  for (const k of TASK_FIELDS) if (present(k)) (to as Pick<TaskFile, TaskField>)[k] = from[k] as never;
};

export async function createTask(tx: Tx, data: SpaceData, f: TaskPatch & { title: string }): Promise<string> {
  const project = findProject(data, f.project || 'inbox');
  const parent = f.parent ? findTask(data, f.parent) : null;
  const projectPath = parent ? parent.project : project.path;
  const folder = parent ? parent.path : projectPath;
  const section = parent ? null : f.section || null;
  if (section && !findProject(data, projectPath).sections.includes(section)) fail(400, `No section "${section}" in ${projectPath}`);
  const slug = await tx.freeSlug(folder, slugify(f.title));
  // A task file with every field (undefined ones are not written, as before).
  const t: TaskFile = {
    path: `${folder}/${slug}`, extra: {}, comments: [], description: '', priority: 4 as Priority, size: null, title: f.title, name: null, who: null,
    at: null, due: null, repeat: null, cadence: null, aim: null, days: [], slot: null, effort: null, rotate: null, until: null,
    section: null, deadline: null, remind: [], remindAt: null, source: null, google: {}, ticks: [], done: null, createdFile: null, updatedFile: null,
  };
  assignFields(t, f, k => f[k] !== undefined);
  t.section = section;
  await writeTask(tx, t);
  return t.path;
}

// patch: any of TASK_FIELDS plus project / parent (null = top level of the project).
export async function updateTask(tx: Tx, data: SpaceData, path: string, patch: TaskPatch): Promise<string> {
  const old = findTask(data, path);
  const t = copy(old);
  assignFields(t, patch, k => k in patch);
  let project = 'project' in patch ? findProject(data, patch.project!).path : old.project;
  let parent = 'parent' in patch ? patch.parent ?? null : project === old.project ? old.parent : null;
  if (parent) {
    const p = findTask(data, parent);
    if (under(p.path, old.path)) fail(400, 'A task cannot be its own sub-task');
    project = p.project;
  }
  if (project !== old.project && !('section' in patch)) t.section = null;
  if (parent) t.section = null;
  if (t.section && !findProject(data, project).sections.includes(t.section)) fail(400, `No section "${t.section}" in ${project}`);

  const folder = parent || project;
  const renamed = 'title' in patch && slugify(patch.title) !== slugify(old.title);
  let next = path;
  if (renamed || folder !== dirOf(path)) {
    const base = renamed ? slugify(patch.title) : baseOf(path);
    next = `${folder}/${await tx.freeSlug(folder, base, folder === dirOf(path) ? baseOf(path) : null)}`;
  }
  if (project !== old.project) { // sub-tasks follow; their sections do not exist in the new project
    for (const s of subtasksOf(data, path)) if (s.section) await writeTask(tx, { ...copy(s), section: null });
  }
  await writeTask(tx, t);
  await tx.move(path, next);
  await moveArchived(tx, path, next); // sub-tasks archived before it
  return next;
}

/** Days from a's date to b's date ("YYYY-MM-DD[THH:MM]"). */
const dayGap = (a: string, b: string): number => Math.round((fromYmd(b.slice(0, 10)).getTime() - fromYmd(a.slice(0, 10)).getTime()) / 864e5);
const plusDays = (date: string, n: number): string => ymd(addDays(fromYmd(date.slice(0, 10)), n));

const tickOf = (t: TaskFile, due: string | null): Tick | undefined => t.ticks.find(x => x.due === due);

/** Complete a task. A repeating one moves to its next date instead, and its deadline with it (the
 * same number of days after the start); past `until` it ends (completed like a one-off). Either way the
 * occurrence gets its tick, in the same file.
 * `instance`: the due date the client saw. When a repeating task has already moved on from it (a
 * second tap, a page not yet refreshed), that instance is done: nothing changes. `past` records such an
 * instance after all, without moving any date: when it was done, or true for now. */
export async function completeTask(tx: Tx, data: SpaceData, path: string, instance?: string | null, past?: string | true | null): Promise<{ path: string; previousDate?: string }> {
  const t = copy(findTask(data, path));
  const now = stamp(data), at = typeof past === 'string' ? past : now;
  if (instance && t.due && t.due !== instance && (t.repeat || past)) {
    if (!past || tickOf(t, instance)) return { path };
    if (instance > t.due) fail(400, `"${t.title}" is due ${t.due.replace('T', ' ')}: that occurrence is still to come`);
    t.ticks = sortTicks([...t.ticks, { due: instance, at }]);
    await writeTask(tx, t);
    return { path };
  }
  if (t.repeat && t.due && !t.done) {
    t.ticks = sortTicks([...t.ticks, { due: t.due, at }]);
    const next = nextDueDate({ date: t.due, string: t.repeat, recurring: true }, todayIn(data.space.timezone));
    if (next && !(t.until && next.slice(0, 10) > t.until)) {
      const previousDate = t.due;
      if (t.deadline) t.deadline = plusDays(next, dayGap(t.due, t.deadline));
      t.due = next;
      await writeTask(tx, t);
      return { path, previousDate };
    }
  }
  for (const x of [t, ...subtasksOf(data, path).map(copy)]) {
    if (x.done) continue;
    x.done = x === t ? at : now;
    await writeTask(tx, x);
  }
  return { path };
}

/** Take a completion back in `t`. `occurrence`: which one of a repeating task, by the due date it had; none:
 * the task itself (its last occurrence with it). Returns whether the task is open there again: an occurrence
 * before the latest one only loses its tick, the dates and `done` stay. */
function untick(t: TaskFile, occurrence: string | null): boolean {
  if (!occurrence) {
    if (t.done) t.ticks = t.ticks.filter(x => x.due !== t.due);
    else if (t.repeat && t.ticks.length) fail(400, `"${t.title}" repeats: say which occurrence was not done (the last one ticked: ${t.ticks.at(-1)!.due.replace('T', ' ')})`);
    return true;
  }
  const latest = t.ticks.at(-1)?.due === occurrence;
  if (!tickOf(t, occurrence)) { // taken back already (a second tap)
    if (t.due === occurrence && !t.done) return true;
    fail(404, `"${t.title}" has no completed occurrence ${occurrence.replace('T', ' ')}`);
  }
  t.ticks = t.ticks.filter(x => x.due !== occurrence);
  if (!latest || !t.repeat || !t.due) return false;
  if (t.due < occurrence) return true; // moved back by hand meanwhile
  if (t.deadline) t.deadline = plusDays(occurrence, dayGap(t.due, t.deadline));
  t.due = occurrence;
  return true;
}

/** An archived task goes back to its place in the project: under its parent if that is live, else into
 * its project, else (the project is gone) into the Inbox; under a free name if its own is taken. */
async function reopenArchived(tx: Tx, data: SpaceData, path: string, home: string, occurrence: string | null): Promise<string> {
  const text = await tx.read(path + '.yaml');
  if (text === null) return fail(404, 'No such task');
  const t = parseTask(text, path, data.space.timezone);
  if (!untick(t, occurrence)) { await writeTask(tx, t); return path; } // only a tick is taken back: it stays there
  const parent = taskAt(data, dirOf(home));
  const project = parent?.project ?? projectAt(data, await projectOfHome(tx.s, home))?.path ?? 'inbox';
  if (parent || (t.section && !findProject(data, project).sections.includes(t.section))) t.section = null;
  t.done = null;
  if (!t.createdFile) { // git's history of inbox/ and projects/ starts anew here: keep an older date in the file
    const first = (await tx.s.git(['log', '--follow', '--format=%aI', '--', path + '.yaml']).catch(() => '')).split('\n').at(-1);
    const day = first && localStamp(data.space.timezone, new Date(first)).slice(0, 10);
    if (day && day < stamp(data).slice(0, 10)) t.createdFile = day;
  }
  const folder = parent?.path ?? project;
  const next = `${folder}/${await tx.freeSlug(folder, baseOf(home))}`;
  await writeTask(tx, t);
  await tx.move(path, next);
  return next;
}

/** Mark a task as not done, also an archived one; `occurrence`: one of a repeating task (see untick).
 * Returns its path (another one from the archive). */
export async function reopenTask(tx: Tx, data: SpaceData, path: string, occurrence: string | null = null): Promise<string> {
  const archived = archivedPath(path);
  if (archived) return reopenArchived(tx, data, path, archived.home, occurrence);
  const t = copy(findTask(data, path));
  if (untick(t, occurrence)) t.done = null;
  await writeTask(tx, t);
  return path;
}

export async function deleteTask(tx: Tx, data: SpaceData, path: string): Promise<string[]> {
  findTask(data, path);
  await tx.remove(path + '.yaml');
  await tx.remove(path);
  await tx.pruneEmpty(dirOf(path));
  return [path, ...subtasksOf(data, path).map(t => t.path)];
}

export async function addComment(tx: Tx, data: SpaceData, path: string, author: string, text: string): Promise<string> {
  const t = copy(findTask(data, path));
  t.comments = [...t.comments, { at: stamp(data), author, text }];
  await writeTask(tx, t);
  return path;
}

// Files of a task and its sub-tasks, re-rooted at `to` (for moving to another Space). The new
// repo has no history of them, so an item older than 30 days keeps its creation date in the file.
export function exportTask(data: SpaceData, path: string, to: string, extra: (t: Task) => Partial<TaskFile> = () => ({})): { path: string; text: string }[] {
  const dayAgo = new Date(Date.now() - 30 * 864e5).toISOString();
  return [findTask(data, path), ...subtasksOf(data, path)].map(t => {
    const createdFile = t.createdFile || (t.created && t.created < dayAgo ? localStamp(data.space.timezone, new Date(t.created)).slice(0, 10) : null);
    const p = to + t.path.slice(path.length);
    return { path: p, text: serializeTask({ ...copy(t), path: p, section: null, createdFile, updatedFile: null, ...extra(t) }) };
  });
}

// ---------- projects ----------
// project.yaml holds the settings, an optional README.md next to it the description. Projects
// are ordered by the `order` list of their parent (space.yaml for top-level ones); unlisted
// ones follow alphabetically.
const parentOf = (path: string): string | null => (dirOf(path) === 'projects' ? null : dirOf(path));

async function writeProject(tx: Tx, p: ProjectFile): Promise<void> {
  await tx.write(p.path + '/project.yaml', serializeProject(p));
  const readme = projectReadme(p);
  if (readme !== null) await tx.write(p.path + '/README.md', readme);
  else if (p._readme) await tx.remove(p.path + '/README.md');
}

// The order list that holds a project's name: space.yaml or the parent's project.yaml.
async function editOrder(tx: Tx, data: SpaceData, parent: string | null, fn: (order: string[]) => string[]): Promise<void> {
  if (parent) {
    const pp = copy(findProject(data, parent));
    const next = fn(pp.order);
    if (JSON.stringify(next) !== JSON.stringify(pp.order)) await writeProject(tx, { ...pp, order: next });
  } else {
    const next = fn(data.space.order);
    if (JSON.stringify(next) !== JSON.stringify(data.space.order)) await tx.write('space.yaml', serializeSpace({ ...data.space, order: next }));
  }
}

/** Project fields as the engine takes them (checked by the caller). */
export interface ProjectPatch { title?: string; color?: string; favorite?: boolean; collapsed?: boolean; description?: string; parent?: string | null; sections?: string[]; collapsed_sections?: string[] }

export async function createProject(tx: Tx, data: SpaceData, f: ProjectPatch & { title: string }): Promise<string> {
  const parentFolder = f.parent ? findProject(data, f.parent).path : 'projects';
  if (parentFolder === 'inbox') fail(400, 'The Inbox cannot have sub-projects');
  const slug = await tx.freeSlug(parentFolder, slugify(f.title, 'project'));
  const p: ProjectFile = { path: `${parentFolder}/${slug}`, extra: {}, title: f.title, color: f.color || 'charcoal', favorite: !!f.favorite, collapsed: false, sections: [], collapsed_sections: [], order: [], deleted: null, description: f.description || '', _readme: '' };
  await writeProject(tx, p);
  return p.path;
}

// patch: title, color, favorite, collapsed, description, parent (null = top level).
export async function updateProject(tx: Tx, data: SpaceData, path: string, patch: ProjectPatch): Promise<string> {
  const old = findProject(data, path);
  const p = copy(old);
  for (const k of ['title', 'color', 'favorite', 'collapsed', 'description', 'sections', 'collapsed_sections'] as const) if (k in patch) (p as ProjectPatch)[k] = patch[k] as never;
  let next = path;
  if (!old.inbox) {
    const parentFolder = 'parent' in patch ? (patch.parent ? findProject(data, patch.parent).path : 'projects') : dirOf(path);
    if (parentFolder === 'inbox') fail(400, 'The Inbox cannot have sub-projects');
    if (under(parentFolder, path)) fail(400, 'A project cannot be inside itself');
    const renamed = 'title' in patch && slugify(patch.title, 'project') !== slugify(old.title, 'project');
    if (renamed || parentFolder !== dirOf(path)) {
      const base = renamed ? slugify(patch.title, 'project') : baseOf(path);
      next = `${parentFolder}/${await tx.freeSlug(parentFolder, base, parentFolder === dirOf(path) ? baseOf(path) : null)}`;
      const name = baseOf(path), newName = baseOf(next);
      if (parentFolder === dirOf(path)) await editOrder(tx, data, parentOf(path), o => o.map(x => (x === name ? newName : x)));
      else await editOrder(tx, data, parentOf(path), o => o.filter(x => x !== name));
    }
  }
  await writeProject(tx, p);
  await tx.move(path, next, { project: true });
  await moveArchived(tx, path, next, { project: true });
  return next;
}

// Deleting a project moves it to archive/<year>/ with `deleted` set. Its done tasks go to the years they
// were done in, like any others; the rest joins what was archived of the project this year.
export async function deleteProject(tx: Tx, data: SpaceData, path: string): Promise<string> {
  const p = copy(findProject(data, path));
  if (p.inbox) fail(400, 'The Inbox cannot be deleted');
  const deleted = stamp(data);
  p.deleted = deleted;
  await writeProject(tx, p);
  await editOrder(tx, data, parentOf(path), o => o.filter(x => x !== baseOf(path)));
  await archiveTasks(tx, data, data.tasks.filter(t => t.done && under(t.path, path)));
  const dest = `archive/${deleted.slice(0, 4)}/${path}`;
  await mergeFolder(tx, path, dest);
  return dest;
}

// Sibling projects in their new order: the parent's `order` list becomes exactly these names.
export async function reorderProjects(tx: Tx, data: SpaceData, paths: string[]): Promise<void> {
  const items = paths.map(p => findProject(data, p)).filter(p => !p.inbox);
  if (!items.length) return;
  const parent = parentOf(items[0]!.path);
  if (items.some(p => parentOf(p.path) !== parent)) fail(400, 'projects of different parents');
  await editOrder(tx, data, parent, () => items.map(p => baseOf(p.path)));
}

// ---------- sections (names in the project's project.yaml) ----------
export async function addSection(tx: Tx, data: SpaceData, projectPath: string, name: string): Promise<void> {
  const p = copy(findProject(data, projectPath));
  if (p.sections.includes(name)) fail(400, `Section "${name}" already exists`);
  p.sections.push(name);
  await writeProject(tx, p);
}

export async function updateSection(tx: Tx, data: SpaceData, projectPath: string, name: string, { name: newName, collapsed }: { name?: string | undefined; collapsed?: boolean | undefined } = {}): Promise<void> {
  const p = copy(findProject(data, projectPath));
  if (!p.sections.includes(name)) fail(404, 'No such section');
  if (newName && newName !== name) {
    if (p.sections.includes(newName)) fail(400, `Section "${newName}" already exists`);
    p.sections = p.sections.map(x => (x === name ? newName : x));
    p.collapsed_sections = p.collapsed_sections.map(x => (x === name ? newName : x));
    for (const t of data.tasks) if (t.project === projectPath && t.section === name) await writeTask(tx, { ...copy(t), section: newName });
  }
  const cur = newName || name;
  if (collapsed !== undefined) p.collapsed_sections = collapsed ? [...new Set([...p.collapsed_sections, cur])] : p.collapsed_sections.filter(x => x !== cur);
  await writeProject(tx, p);
}

// Deleting a section deletes its tasks (as in the UI's confirmation).
export async function deleteSection(tx: Tx, data: SpaceData, projectPath: string, name: string): Promise<void> {
  const p = copy(findProject(data, projectPath));
  if (!p.sections.includes(name)) fail(404, 'No such section');
  p.sections = p.sections.filter(x => x !== name);
  p.collapsed_sections = p.collapsed_sections.filter(x => x !== name);
  await writeProject(tx, p);
  for (const t of data.tasks) if (t.project === projectPath && t.section === name && !t.parent) await deleteTask(tx, data, t.path);
}

export async function reorderSections(tx: Tx, data: SpaceData, projectPath: string, names: string[]): Promise<void> {
  const p = copy(findProject(data, projectPath));
  const known = names.filter(n => p.sections.includes(n));
  p.sections = [...known, ...p.sections.filter(n => !known.includes(n))];
  await writeProject(tx, p);
}

// ---------- archive ----------
// Local completion stamp of a task (`done: true` = time unknown: its last change).
export const doneStamp = (data: SpaceData, t: Task): string | null => (t.done === true ? localStamp(data.space.timezone, new Date(t.updated)) : t.done || null);

// Tasks done more than `days` ago (with all their sub-tasks done) move to archive/<year>/<path>.
export async function archiveDone(tx: Tx, data: SpaceData, days = 14): Promise<number> {
  const cutoff = localStamp(data.space.timezone, new Date(Date.now() - days * 864e5));
  return archiveTasks(tx, data, data.tasks.filter(t => t.done && doneStamp(data, t)! < cutoff));
}

/** Move done tasks to archive/<year done>/<path>, those whose sub-tasks are all done; how many. */
async function archiveTasks(tx: Tx, data: SpaceData, tasks: Task[]): Promise<number> {
  const due = tasks.filter(t => subtasksOf(data, t.path).every(s => s.done));
  const roots = due.filter(t => !due.some(o => o !== t && t.path.startsWith(o.path + '/')));
  for (const t of roots) await mergeTask(tx, t.path, `archive/${doneStamp(data, t)!.slice(0, 4)}/${t.path}`);
  return roots.length;
}
