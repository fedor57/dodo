// The archive: archive/<year done>/<the path it had>. Done tasks move there after 14 days
// (engine.ts, archiveDone) and stay for good: they are the history a project's completed list and the
// marks of goals are read from. Nothing here runs when a Space is loaded.
//
// The reader opens only what a question needs: the years its range touches and, in them, the path it
// asks about. What it read is kept until the Space is loaded again (a change, a pull).
// One exception to "archive/<year> holds what was done that year": a sub-task goes with its parent, so
// one closed in an earlier year than its parent is found only by a range that touches the later year.
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseTask } from './kinds/task.ts';
import { localStamp } from './format.ts';
import { SAFE_NAME } from './store.ts';
import type { Space, Tx } from './store.ts';
import type { SpaceData, Task } from './types.ts';

const dirOf = (p: string): string => p.slice(0, p.lastIndexOf('/'));
const baseOf = (p: string): string => p.slice(p.lastIndexOf('/') + 1);

const ARCHIVED = /^archive\/(\d{4})\/((?:inbox|projects)\/.+)$/;
/** "archive/2026/projects/home/x" -> its year and the path it had; null for any other path (also one
 * with parts that are no safe file names). */
export function archivedPath(p: string): { year: string; home: string } | null {
  const m = ARCHIVED.exec(p);
  return m && m[2]!.split('/').every(x => SAFE_NAME.test(x)) ? { year: m[1]!, home: m[2]! } : null;
}

/** A done task, live or archived. */
export interface DoneTask {
  /** its path is where the file is now; project and parent are the ones it had, without archive/<year>/ */
  task: Task;
  /** the path it had before the archive */
  home: string;
  /** local "YYYY-MM-DD HH:MM" when it was done (a date alone when the file has no time) */
  stamp: string;
  archived: boolean;
  /** closed together with its parent, which is in the list too */
  withParent: boolean;
}

type Cache = { version: number; read: Map<string, Promise<unknown>> };
const caches = new WeakMap<Space, Cache>();
/** What was read for a question, until the Space is loaded again. */
export function cached<T>(s: Space, key: string, fn: () => Promise<T>): Promise<T> {
  let c = caches.get(s);
  if (!c || c.version !== s.version) caches.set(s, c = { version: s.version, read: new Map() });
  let p = c.read.get(key) as Promise<T> | undefined;
  if (!p) c.read.set(key, p = fn());
  return p;
}

const list = (s: Space, rel: string) => fs.readdir(s.abs(rel), { withFileTypes: true }).catch(() => []);
const exists = (s: Space, rel: string): Promise<boolean> => fs.access(s.abs(rel)).then(() => true, () => false);

/** The years that have a folder in the archive, oldest first. */
export const archiveYears = (s: Space): Promise<string[]> =>
  cached(s, 'years', async () => (await list(s, 'archive')).filter(e => e.isDirectory() && /^\d{4}$/.test(e.name)).map(e => e.name).sort());

/** The project a path belonged to: the nearest folder above it that is a project, now or in the archive. */
export async function projectOfHome(s: Space, home: string): Promise<string> {
  for (let d = dirOf(home); ; d = dirOf(d)) {
    if (!d.includes('/') || dirOf(d) === 'projects' || s.data.projects.some(p => p.path === d)) return d;
    const deleted = await cached(s, `project:${d}`, async () => {
      for (const y of await archiveYears(s)) if (await exists(s, `archive/${y}/${d}/project.yaml`)) return true;
      return false;
    });
    if (deleted) return d;
  }
}

/** A task file in the archive; stamp null: an open task of a deleted project. */
type Archived = Omit<DoneTask, 'stamp'> & { stamp: string | null };
const isDone = (t: Archived): t is DoneTask => !!t.stamp;

/** When a file with `done: true` (time unknown) was last edited: git's last commit that did more than move it. */
async function lastEdit(s: Space, file: string): Promise<string> {
  const out = await s.git(['log', '--follow', '-M', '--format=%x00%aI', '--name-status', '--', file]).catch(() => '');
  const commits = out.split('\0').filter(Boolean).map(c => c.trim().split('\n').filter(Boolean));
  const hit = commits.find(c => !c.slice(1).every(l => l.startsWith('R100'))) ?? commits.at(-1);
  return localStamp(s.data.space.timezone, hit ? new Date(hit[0]!) : new Date());
}

async function readFile(s: Space, year: string, home: string): Promise<Archived | null> {
  const p = `archive/${year}/${home}`;
  try {
    const t = parseTask(await fs.readFile(s.abs(`${p}.yaml`), 'utf8'), p, s.data.space.timezone);
    const stamp = t.done === true ? t.updatedFile ?? await lastEdit(s, `${p}.yaml`) : t.done;
    const project = await projectOfHome(s, home);
    const task: Task = { ...t, done: stamp || null, project, parent: dirOf(home) === project ? null : dirOf(home), created: '', updated: '' };
    return { task, home, stamp, archived: true, withParent: false };
  } catch { return null; } // gone meanwhile, or unreadable: a broken file never hides the others
}

/** The tasks in one folder of one archived year, sub-folders included. */
const readFolder = (s: Space, year: string, home: string): Promise<Archived[]> => cached(s, `${year}:${home}`, async () => {
  const out: Archived[] = [];
  const walk = async (rel: string): Promise<void> => {
    for (const e of await list(s, `archive/${year}/${rel}`)) {
      const name = e.name.replace(/\.yaml$/, '');
      if (!SAFE_NAME.test(name)) continue;
      if (e.isDirectory()) await walk(`${rel}/${e.name}`);
      else if (e.name.endsWith('.yaml') && e.name !== 'project.yaml') { const t = await readFile(s, year, `${rel}/${name}`); if (t) out.push(t); }
    }
  };
  await walk(home);
  return out;
});

/** A live done task as the reader gives it. */
const liveDone = (data: SpaceData, t: Task): DoneTask =>
  ({ task: t, home: t.path, stamp: t.done === true ? localStamp(data.space.timezone, new Date(t.updated)) : t.done!, archived: false, withParent: false });

/** The task files that are, or were, `under` a path (see completed), live ones and those in the archive of
 * the years from `from` to `to`. */
async function filesUnder(s: Space, from: string, to: string, under?: string): Promise<{ live: Task[]; archived: Archived[] }> {
  const inArchive = under ? archivedPath(under) : null;
  const home = inArchive?.home ?? under;
  const isProject = !home || s.data.projects.some(p => p.path === home) || (await projectOfHome(s, `${home}/x`)) === home;
  const live = inArchive ? [] : s.data.tasks.filter(t => !home || t.path === home || t.path.startsWith(home + '/'));
  const out: Archived[] = [];
  for (const y of await archiveYears(s)) {
    if (y < from.slice(0, 4) || y > to.slice(0, 4)) continue;
    if (!home) { out.push(...await readFolder(s, y, 'inbox'), ...await readFolder(s, y, 'projects')); continue; }
    if (!isProject) {
      if (inArchive && inArchive.year !== y) continue; // one file: another year's is another task
      // The same name in the archive is an earlier task; only its folder (sub-tasks archived before it) is this one's.
      const own = await exists(s, `archive/${y}/${home}.yaml`);
      if (inArchive) { const t = own ? await readFile(s, y, home) : null; if (t) out.push(t); } else if (own) continue;
    }
    out.push(...await readFolder(s, y, home));
  }
  return { live, archived: out };
}

/** Done tasks completed from `from` to `to` (local dates, inclusive), newest first.
 * under: a project (its sub-projects too) or one task (its sub-tasks too), by its path, live or
 * archived; none: the whole Space. */
export async function completed(s: Space, from: string, to: string, under?: string): Promise<DoneTask[]> {
  const { live, archived } = await filesUnder(s, from, to, under);
  const out = [...live.filter(t => t.done).map(t => liveDone(s.data, t)), ...archived.filter(isDone)];
  const stamps = new Map(out.map(d => [d.task.path, d.stamp]));
  for (const d of out) d.withParent = stamps.get(dirOf(d.task.path)) === d.stamp;
  return out.filter(d => d.stamp.slice(0, 10) >= from && d.stamp.slice(0, 10) <= to)
    .sort((a, b) => b.stamp.localeCompare(a.stamp) || a.home.localeCompare(b.home));
}

/** The tasks under a path (as in completed) that have ticks, also open ones and those of a deleted project.
 * A file is archived no earlier than its last tick, so the years from `from` on are enough. */
export async function ticked(s: Space, from: string, under: string): Promise<Task[]> {
  const { live, archived } = await filesUnder(s, from, '9999', under);
  return [...live, ...archived.map(a => a.task)].filter(t => t.ticks.length);
}

/** One archived task by its path, with its archived sub-tasks; null when there is none. */
export async function archivedTask(s: Space, p: string): Promise<{ task: Task; subtasks: Task[] } | null> {
  const a = archivedPath(p);
  const t = a && await readFile(s, a.year, a.home);
  if (!t || !isDone(t)) return null;
  const inside = (await readFolder(s, a.year, a.home)).filter(isDone);
  return { task: t.task, subtasks: inside.filter(x => x.task.parent === a.home).map(x => x.task) };
}

/** The years with a done task of this project (not of its sub-projects), newest first. */
export async function completedYears(s: Space, project: string): Promise<number[]> {
  const years = new Set(s.data.tasks.filter(t => t.done && t.project === project).map(t => liveDone(s.data, t).stamp.slice(0, 4)));
  // Names only, no file is opened: any task file in the project's folder or a sub-task folder of it.
  const has = async (year: string, home: string): Promise<boolean> => {
    for (const e of await list(s, `archive/${year}/${home}`)) {
      if (e.isFile() && e.name.endsWith('.yaml') && e.name !== 'project.yaml') return true;
      if (e.isDirectory() && await projectOfHome(s, `${home}/${e.name}/x`) === project && await has(year, `${home}/${e.name}`)) return true;
    }
    return false;
  };
  for (const y of await archiveYears(s)) if (!years.has(y) && await has(y, project)) years.add(y);
  return [...years].map(Number).sort((a, b) => b - a);
}

// ---------- moves that touch the archive ----------
/** Move a folder into another, which may exist: what is there already keeps its name, a task that
 * comes with a taken name gets the next free one; links follow. project.yaml and README.md are the
 * later ones (git has the others). */
export async function mergeFolder(tx: Tx, from: string, to: string): Promise<void> {
  if (from === to || !(await tx.exists(from))) return;
  if (!(await tx.exists(to))) { await tx.move(from, to, { project: true }); return; }
  const entries = await fs.readdir(tx.s.abs(from), { withFileTypes: true });
  const tasks = entries.filter(e => e.isFile() && e.name.endsWith('.yaml') && e.name !== 'project.yaml').map(e => e.name.slice(0, -5));
  for (const n of tasks) await mergeTask(tx, `${from}/${n}`, `${to}/${n}`);
  for (const e of entries) {
    if (tasks.includes(e.name.replace(/\.yaml$/, ''))) continue;
    if (e.isDirectory()) await mergeFolder(tx, `${from}/${e.name}`, `${to}/${e.name}`);
    else await tx.rename(`${from}/${e.name}`, `${to}/${e.name}`);
  }
  await tx.rewriteLinks(from, to);
}

/** Move a task (file and sub-tasks) to a path in the archive or a merged folder. A folder there
 * without a task of that name holds sub-tasks archived before their parent: they come together again. */
export async function mergeTask(tx: Tx, from: string, to: string): Promise<string> {
  const taken = await tx.exists(`${to}.yaml`) || await tx.exists(`${to}/project.yaml`);
  const dest = taken ? `${dirOf(to)}/${await tx.freeSlug(dirOf(to), baseOf(to))}` : to;
  await tx.rename(`${from}.yaml`, `${dest}.yaml`);
  await mergeFolder(tx, from, dest);
  await tx.rewriteLinks(from, dest);
  return dest;
}

/** After a live project or task moved from one path to another: its archived tasks go with it. */
export async function moveArchived(tx: Tx, from: string, to: string, { project = false }: { project?: boolean } = {}): Promise<void> {
  if (from === to) return;
  const years = (await fs.readdir(tx.s.abs('archive')).catch(() => [])).filter(y => /^\d{4}$/.test(y));
  for (const y of years) {
    // A task of the same name in the archive is another, earlier one: the folder is its own.
    if (!project && await tx.exists(path.posix.join('archive', y, `${from}.yaml`))) continue;
    await mergeFolder(tx, `archive/${y}/${from}`, `archive/${y}/${to}`);
  }
}
