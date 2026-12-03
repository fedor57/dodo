// Storage v1 records (space.json, projects.json, sections.json, tasks.json, also what the
// Todoist importer produces) -> v2 files (Markdown with frontmatter). scripts/migrate-v3.ts
// converts those to v3; it is the one to run.
import fs from 'node:fs';
import path from 'node:path';
import { serializeTask, serializeProject, serializeSpace, slugify, uniqueSlug, localStamp } from './lib/format-v2.ts';
import type { V2Member } from './lib/format-v2.ts';

// Storage v1 records (the shapes of the old JSON files; the Todoist importer builds them too).
export interface V1Space {
  name?: string;
  color?: string;
  timezone?: string;
  members?: V2Member[];
}

export interface V1Project {
  id: string;
  name: string;
  color?: string;
  parentId?: string | null;
  order?: number;
  favorite?: boolean;
  collapsed?: boolean;
  inbox?: boolean;
  description?: string;
}

export interface V1Section {
  id: string;
  name: string;
  projectId: string;
  order?: number;
  collapsed?: boolean;
}

export interface V1Due {
  date: string;
  string: string;
  recurring: boolean;
}

export interface V1Comment {
  text: string;
  author?: string | null;
  postedAt: string;
}

export interface V1Task {
  id: string;
  content: string;
  description?: string;
  projectId: string;
  sectionId?: string | null;
  parentId?: string | null;
  order?: number;
  priority?: number;
  due?: V1Due | null;
  deadline?: string | null;
  assignee?: string | null;
  source?: { type: string; url?: string | null; externalId?: string | null } | null;
  comments?: V1Comment[];
  completed?: boolean;
  completedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

/** A file to write: repo-relative path and contents. */
export interface FileText {
  path: string;
  text: string;
}

const byOrder = (a: { order?: number }, b: { order?: number }) => (a.order ?? 0) - (b.order ?? 0);
const order = (o: unknown) => (typeof o === 'number' ? o * 1000 : undefined);

// v1 records -> [{path, text}] of v2 files (inbox/, projects/). Deterministic.
export function v1ToFiles({ space = {}, projects = [], sections = [], tasks = [] }: {
  space?: V1Space; projects?: V1Project[]; sections?: V1Section[]; tasks?: V1Task[];
}): { files: FileText[]; spaceYaml: string } {
  const tz = space.timezone || 'UTC';
  const files: FileText[] = [];
  const names = new Map<string, Set<string>>(); // folder -> Set of taken names (task files and folders share them)
  const take = (folder: string, base: string) => {
    if (!names.has(folder)) names.set(folder, new Set());
    const set = names.get(folder)!;
    const name = uniqueSlug(base, n => set.has(n));
    set.add(name);
    return `${folder}/${name}`;
  };

  // Projects: folders from the parentId tree.
  const inbox = projects.find(p => p.inbox);
  const folder = new Map<string, string>(inbox ? [[inbox.id, 'inbox']] : []);
  const kids = Map.groupBy(projects.filter(p => !p.inbox), p => (p.parentId && projects.some(x => x.id === p.parentId && !x.inbox) ? p.parentId : null));
  const walk = (parentId: string | null, parentFolder: string) => {
    for (const p of (kids.get(parentId) || []).sort(byOrder)) {
      folder.set(p.id, take(parentFolder, slugify(p.name, 'project')));
      walk(p.id, folder.get(p.id)!);
    }
  };
  walk(null, 'projects');

  const sectionName = new Map<string, string>();
  for (const p of projects) {
    const secs = sections.filter(s => s.projectId === p.id).sort(byOrder);
    const used = new Set<string>();
    for (const s of secs) {
      const name = uniqueSlug(s.name.trim() || 'Section', n => used.has(n)).replace(/-(\d+)$/, ' ($1)');
      used.add(name);
      sectionName.set(s.id, name);
    }
    const isInbox = p === inbox;
    const readme = {
      path: folder.get(p.id), title: isInbox && p.name === 'Inbox' ? undefined : p.name, color: p.color, order: isInbox ? undefined : order(p.order),
      favorite: !!p.favorite, collapsed: !!p.collapsed, sections: secs.map(s => sectionName.get(s.id)),
      collapsed_sections: secs.filter(s => s.collapsed).map(s => sectionName.get(s.id)), description: p.description || '',
    };
    if (isInbox && !readme.sections.length && !readme.description && !readme.favorite) continue; // inbox/README.md is optional
    if (isInbox) readme.title = readme.title || 'Inbox';
    files.push({ path: `${readme.path}/README.md`, text: serializeProject(readme) });
  }

  // Tasks: parents before children, siblings by order.
  const taskPath = new Map<string, string>();
  const byParent = Map.groupBy(tasks, t => (t.parentId && tasks.some(x => x.id === t.parentId) ? t.parentId : null));
  const stamp = (s: string) => { const d = new Date(s); return isNaN(+d) ? String(s || '') : localStamp(tz, d); };
  const writeTasks = (parentId: string | null) => {
    for (const t of (byParent.get(parentId) || []).sort(byOrder)) {
      const dir = parentId ? taskPath.get(parentId)! : folder.get(t.projectId) || 'inbox'; // parents are written first
      const p = take(dir, slugify(t.content));
      taskPath.set(t.id, p);
      const src = t.source && { type: t.source.type, id: t.source.externalId ?? undefined, url: t.source.url ?? undefined };
      files.push({
        path: p + '.md',
        text: serializeTask({
          path: p, title: t.content.replace(/\s*\n\s*/g, ' '), description: t.description || '',
          due: t.due?.date, repeat: t.due?.recurring ? t.due.string : undefined,
          priority: t.priority || 4, section: !parentId && t.sectionId ? sectionName.get(t.sectionId) : undefined,
          order: order(t.order), deadline: t.deadline || undefined, assignee: t.assignee || undefined,
          source: src, created: t.createdAt, updated: t.updatedAt,
          done: t.completed ? t.completedAt || t.updatedAt : undefined,
          comments: (t.comments || []).map(c => ({ at: stamp(c.postedAt), author: c.author || '', text: c.text })),
        }),
      });
      writeTasks(t.id);
    }
  };
  writeTasks(null);
  return { files, spaceYaml: serializeSpace({ name: space.name, color: space.color, timezone: tz, members: space.members || [], extra: {} }) };
}

export function writeFiles(dir: string, files: FileText[]) {
  for (const f of files) {
    const abs = path.join(dir, ...f.path.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, f.text);
  }
}
