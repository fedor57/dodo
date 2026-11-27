// Task, project and section operations on a v3 Space. Ids are repo paths: a task is its file
// path without ".yaml", a project its folder. Every function works inside one change (tx) and
// returns the new path of the item it changed. Files hold content only: no ids, no order
// numbers, no bookkeeping dates (git has those).
import { serializeTask, serializeProject, serializeSpace, projectReadme, slugify, localStamp } from './format.js';
import { nextDueDate, fromYmd, ymd } from '../public/lib/dates.js';

export class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
export const fail = (status, msg) => { throw new HttpError(status, msg); };

const dirOf = p => p.slice(0, p.lastIndexOf('/'));
const baseOf = p => p.slice(p.lastIndexOf('/') + 1);
const under = (p, root) => p === root || p.startsWith(root + '/');

export const taskAt = (data, p) => data.tasks.find(t => t.path === p);
export const projectAt = (data, p) => data.projects.find(x => x.path === p);
export const findTask = (data, p) => taskAt(data, p) || fail(404, 'No such task');
export const findProject = (data, p) => projectAt(data, p) || fail(404, 'No such project');
export const subtasksOf = (data, p) => data.tasks.filter(t => t.path.startsWith(p + '/'));
const copy = x => structuredClone(x);

export function todayIn(tz) {
  try {
    return fromYmd(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
  } catch { return fromYmd(ymd(new Date())); }
}

const stamp = data => localStamp(data.space.timezone);
// A task file as written after an edit by dodo: an imported `updated` no longer applies.
const writeTask = (tx, t) => tx.write(t.path + '.yaml', serializeTask({ ...t, updatedFile: null }));

// ---------- tasks ----------
const TASK_FIELDS = ['title', 'description', 'priority', 'due', 'repeat', 'deadline', 'assignee', 'source', 'section'];

export async function createTask(tx, data, f) {
  const project = findProject(data, f.project || 'inbox');
  const parent = f.parent ? findTask(data, f.parent) : null;
  const projectPath = parent ? parent.project : project.path;
  const folder = parent ? parent.path : projectPath;
  const section = parent ? null : f.section || null;
  if (section && !findProject(data, projectPath).sections.includes(section)) fail(400, `No section "${section}" in ${projectPath}`);
  const slug = await tx.freeSlug(folder, slugify(f.title));
  const t = { path: `${folder}/${slug}`, extra: {}, comments: [], description: '', priority: 4 };
  for (const k of TASK_FIELDS) if (f[k] !== undefined) t[k] = f[k];
  t.section = section;
  await writeTask(tx, t);
  return t.path;
}

// patch: any of TASK_FIELDS plus project / parent (null = top level of the project).
export async function updateTask(tx, data, path, patch) {
  const old = findTask(data, path);
  const t = copy(old);
  for (const k of TASK_FIELDS) if (k in patch) t[k] = patch[k];
  let project = 'project' in patch ? findProject(data, patch.project).path : old.project;
  let parent = 'parent' in patch ? patch.parent : project === old.project ? old.parent : null;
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
  return next;
}

export async function completeTask(tx, data, path) {
  const t = copy(findTask(data, path));
  const now = stamp(data);
  if (t.repeat && t.due) {
    const next = nextDueDate({ date: t.due, string: t.repeat, recurring: true }, todayIn(data.space.timezone));
    if (next) {
      const previousDate = t.due;
      t.due = next;
      await writeTask(tx, t);
      await tx.append(`log/${now.slice(0, 7)}.md`, `- ${now} [[${path}]] ${t.title.replace(/\n/g, ' ')}\n`);
      return { path, previousDate };
    }
  }
  for (const x of [t, ...subtasksOf(data, path).map(copy)]) {
    if (x.done) continue;
    x.done = now;
    await writeTask(tx, x);
  }
  return { path };
}

export async function reopenTask(tx, data, path, previousDate) {
  const t = copy(findTask(data, path));
  if (previousDate && t.due) t.due = previousDate; // undo a recurring completion
  t.done = null;
  await writeTask(tx, t);
  return path;
}

export async function deleteTask(tx, data, path) {
  findTask(data, path);
  await tx.remove(path + '.yaml');
  await tx.remove(path);
  await tx.pruneEmpty(dirOf(path));
  return [path, ...subtasksOf(data, path).map(t => t.path)];
}

export async function addComment(tx, data, path, author, text) {
  const t = copy(findTask(data, path));
  t.comments = [...t.comments, { at: stamp(data), author, text }];
  await writeTask(tx, t);
  return path;
}

// Files of a task and its sub-tasks, re-rooted at `to` (for moving to another Space). The new
// repo has no history of them, so an item older than 30 days keeps its creation date in the file.
export function exportTask(data, path, to, extra = () => ({})) {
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
const parentOf = path => (dirOf(path) === 'projects' ? null : dirOf(path));

async function writeProject(tx, p) {
  await tx.write(p.path + '/project.yaml', serializeProject(p));
  const readme = projectReadme(p);
  if (readme !== null) await tx.write(p.path + '/README.md', readme);
  else if (p._readme) await tx.remove(p.path + '/README.md');
}

// The order list that holds a project's name: space.yaml or the parent's project.yaml.
async function editOrder(tx, data, parent, fn) {
  if (parent) {
    const pp = copy(findProject(data, parent));
    const next = fn(pp.order);
    if (JSON.stringify(next) !== JSON.stringify(pp.order)) await writeProject(tx, { ...pp, order: next });
  } else {
    const next = fn(data.space.order);
    if (JSON.stringify(next) !== JSON.stringify(data.space.order)) await tx.write('space.yaml', serializeSpace({ ...data.space, order: next }));
  }
}

export async function createProject(tx, data, f) {
  const parentFolder = f.parent ? findProject(data, f.parent).path : 'projects';
  if (parentFolder === 'inbox') fail(400, 'The Inbox cannot have sub-projects');
  const slug = await tx.freeSlug(parentFolder, slugify(f.title, 'project'));
  const p = { path: `${parentFolder}/${slug}`, extra: {}, title: f.title, color: f.color || 'charcoal', favorite: !!f.favorite, collapsed: false, sections: [], collapsed_sections: [], order: [], description: f.description || '' };
  await writeProject(tx, p);
  return p.path;
}

// patch: title, color, favorite, collapsed, description, parent (null = top level).
export async function updateProject(tx, data, path, patch) {
  const old = findProject(data, path);
  const p = copy(old);
  for (const k of ['title', 'color', 'favorite', 'collapsed', 'description', 'sections', 'collapsed_sections']) if (k in patch) p[k] = patch[k];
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
  return next;
}

// Deleting a project moves it to archive/<year>/ with `deleted` set.
export async function deleteProject(tx, data, path) {
  const p = copy(findProject(data, path));
  if (p.inbox) fail(400, 'The Inbox cannot be deleted');
  p.deleted = stamp(data);
  await writeProject(tx, p);
  await editOrder(tx, data, parentOf(path), o => o.filter(x => x !== baseOf(path)));
  const folder = `archive/${p.deleted.slice(0, 4)}/${dirOf(path)}`;
  const dest = `${folder}/${await tx.freeSlug(folder, baseOf(path))}`;
  await tx.move(path, dest, { project: true });
  return dest;
}

// Sibling projects in their new order: the parent's `order` list becomes exactly these names.
export async function reorderProjects(tx, data, paths) {
  const items = paths.map(p => findProject(data, p)).filter(p => !p.inbox);
  if (!items.length) return;
  const parent = parentOf(items[0].path);
  if (items.some(p => parentOf(p.path) !== parent)) fail(400, 'projects of different parents');
  await editOrder(tx, data, parent, () => items.map(p => baseOf(p.path)));
}

// ---------- sections (names in the project's project.yaml) ----------
export async function addSection(tx, data, projectPath, name) {
  const p = copy(findProject(data, projectPath));
  if (p.sections.includes(name)) fail(400, `Section "${name}" already exists`);
  p.sections.push(name);
  await writeProject(tx, p);
}

export async function updateSection(tx, data, projectPath, name, { name: newName, collapsed } = {}) {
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
export async function deleteSection(tx, data, projectPath, name) {
  const p = copy(findProject(data, projectPath));
  if (!p.sections.includes(name)) fail(404, 'No such section');
  p.sections = p.sections.filter(x => x !== name);
  p.collapsed_sections = p.collapsed_sections.filter(x => x !== name);
  await writeProject(tx, p);
  for (const t of data.tasks) if (t.project === projectPath && t.section === name && !t.parent) await deleteTask(tx, data, t.path);
}

export async function reorderSections(tx, data, projectPath, names) {
  const p = copy(findProject(data, projectPath));
  const known = names.filter(n => p.sections.includes(n));
  p.sections = [...known, ...p.sections.filter(n => !known.includes(n))];
  await writeProject(tx, p);
}

// ---------- archive ----------
// Local completion stamp of a task (`done: true` = time unknown: its last change).
export const doneStamp = (data, t) => (t.done === true ? localStamp(data.space.timezone, new Date(t.updated)) : t.done || null);

// Tasks done more than `days` ago (with all their sub-tasks done) move to archive/<year>/<path>.
export async function archiveDone(tx, data, days = 14) {
  const cutoff = localStamp(data.space.timezone, new Date(Date.now() - days * 864e5));
  const due = data.tasks.filter(t => t.done && doneStamp(data, t) < cutoff && subtasksOf(data, t.path).every(s => s.done));
  const roots = due.filter(t => !due.some(o => o !== t && t.path.startsWith(o.path + '/')));
  for (const t of roots) {
    const folder = `archive/${doneStamp(data, t).slice(0, 4)}/${dirOf(t.path)}`;
    await tx.move(t.path, `${folder}/${await tx.freeSlug(folder, baseOf(t.path))}`);
  }
  return roots.length;
}
