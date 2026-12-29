#!/usr/bin/env node
// One-time import of a Todoist CSV backup into a Space repo (see scripts/todoist-backup-format.md).
// Usage: node scripts/import-todoist.ts <space-dir> [--from <dir>] [--commit]
//   --from  folder with the backup zip, todoist-projects-tree.json and optional delta-*.json
//           (default: <space-dir>/import/todoist)
// Rewrites inbox/ and projects/ in the Space (storage v3; the Todoist creation and last
// change dates are kept in the files, since git only knows the import). File names come from the titles and
// the output is deterministic, so re-importing gives a readable diff.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseRecurrence, firstOccurrence, parseDue, ymd, fromYmd, MON_SHORT } from '../shared/dates.ts';
import { validateSpace } from './validate.ts';
import { commitAll } from './init-space.ts';
import { parseSpace, serializeSpace, serializeProject, slugify, uniqueSlug, localStamp } from '../server/format.ts';
import { serializeTask } from '../server/kinds/task.ts';
import type { Due } from '../shared/types.ts';
import type { ProjectFile, SpaceFile } from '../server/types.ts';

/** todoist-projects-tree.json: the project hierarchy, captured apart from the backup. */
export interface TodoistTree {
  projects?: { id: string; name?: string; color?: string; parent?: string | null; favorite?: boolean; collapsed?: boolean; inbox?: boolean }[];
}

/** A task in a delta file: the first one in the project whose title starts with `match`. */
interface DeltaMatch {
  project: string;
  match: string;
}

/** delta-*.json: changes made after the backup. */
export interface TodoistDelta {
  /** "YYYY-MM-DD" */
  asOf?: string;
  remove?: DeltaMatch[];
  update?: (DeltaMatch & { date?: string; deadline?: string | null; description?: string })[];
  add?: { project: string; content: string; description?: string; priority?: number; date?: string; deadline?: string | null }[];
}

// What the backup holds, read into records that still carry Todoist's ids; todoistToFiles turns
// them into Space files. `order` is the position among siblings.
export interface ImportedProject {
  id: string;
  name: string;
  color: string;
  parentId: string | null;
  order: number;
  favorite: boolean;
  collapsed: boolean;
  inbox?: true;
  description?: string;
}

export interface ImportedSection {
  id: string;
  name: string;
  projectId: string;
  order: number;
  collapsed: boolean;
}

export interface ImportedComment {
  text: string;
  author: string | null;
  /** ISO UTC */
  postedAt: string;
}

export interface ImportedTask {
  id: string;
  content: string;
  description: string;
  projectId: string;
  sectionId: string | null;
  parentId: string | null;
  order: number;
  priority: number;
  due: Due | null;
  deadline: string | null;
  comments: ImportedComment[];
  /** ISO UTC */
  createdAt: string;
  updatedAt: string;
}

export interface Imported { projects: ImportedProject[]; sections: ImportedSection[]; tasks: ImportedTask[]; warnings: string[] }

// RFC 4180 CSV (quoted fields may contain commas, newlines and "").
export function parseCsv(text: string): Record<string, string>[] {
  text = text.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [head, ...rest] = rows;
  return rest.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

const stableId = (...parts: (string | number)[]) => {
  const h = crypto.createHash('sha256').update(parts.join('\0')).digest();
  const A = '23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  return Array.from(h.subarray(0, 12), b => A[b % A.length]).join('');
};

// "20 Nov" / "5 May 2027" / "20 Nov 10:00" relative to the export date (no year = export year).
function parseTodoistDate(s: string, exportDate: Date): string | null {
  const m = /^(\d{1,2}) ([A-Za-z]{3})(?: (\d{4}))?(?: (\d{1,2}:\d{2}))?$/.exec(s.trim());
  if (m) {
    const mon = MON_SHORT.findIndex(x => x.toLowerCase() === m[2].toLowerCase());
    if (mon >= 0) {
      const d = ymd(new Date(m[3] ? +m[3] : exportDate.getFullYear(), mon, +m[1]));
      return m[4] ? `${d}T${m[4].padStart(5, '0')}` : d;
    }
  }
  return parseDue(s, exportDate)?.date || null;
}

export function importTodoist({ csvFiles, tree, delta, exportAt }: {
  csvFiles: { name: string; text: string }[];
  tree?: TodoistTree | null;
  delta?: TodoistDelta | null;
  /** ISO UTC */
  exportAt: string;
}): Imported {
  const exportDate = fromYmd(exportAt.slice(0, 10));
  const treeList = tree?.projects || [];
  const projects: ImportedProject[] = [], sections: ImportedSection[] = [], tasks: ImportedTask[] = [];
  const warnings: string[] = [];

  const fileProjects = csvFiles.map(({ name, text }) => {
    const m = /^(.*) \[([^\]]+)\]\.csv$/.exec(path.basename(name));
    return { name: m ? m[1] : path.basename(name, '.csv'), id: m ? m[2] : stableId(name), rows: parseCsv(text) };
  });
  for (const fp of fileProjects) {
    const ti = treeList.findIndex(t => t.id === fp.id);
    const t: Partial<(typeof treeList)[number]> = treeList[ti] || {};
    if (ti < 0) warnings.push(`project "${fp.name}" is not in the projects tree: imported at top level`);
    projects.push({
      id: fp.id, name: t.name || fp.name, color: t.color || 'charcoal', parentId: t.parent || null,
      order: ti >= 0 ? ti : treeList.length + projects.length, favorite: !!t.favorite, collapsed: !!t.collapsed,
      ...(t.inbox || /^inbox$/i.test(fp.name) ? { inbox: true } : {}),
    });
  }
  // Orders within siblings: renumber 1..n by tree order.
  const groups = Map.groupBy(projects, p => p.parentId);
  for (const g of groups.values()) g.sort((a, b) => a.order - b.order).forEach((p, i) => { p.order = i; });

  for (const fp of fileProjects) {
    const project = projects.find(p => p.id === fp.id)!; // pushed above
    let section: ImportedSection | null = null, last: ImportedTask | null = null, order = 0;
    const stack: ImportedTask[] = [];
    fp.rows.forEach((r, rowIndex) => {
      const type = r.TYPE;
      if (type === 'section') {
        section = { id: stableId(fp.id, 'section', r.CONTENT, rowIndex), name: r.CONTENT, projectId: fp.id, order: sections.filter(s => s.projectId === fp.id).length + 1, collapsed: r.IS_COLLAPSED === 'True' };
        sections.push(section);
        stack.length = 0;
      } else if (type === 'task') {
        const indent = Math.max(1, +r.INDENT || 1);
        const parent = indent > 1 ? stack[indent - 2] || null : null;
        let due: Due | null = null;
        const ds = r.DATE.trim();
        if (ds) {
          const rule = parseRecurrence(ds);
          if (/^every/i.test(ds) && rule) due = { date: ymd(firstOccurrence(rule, exportDate)), string: ds, recurring: true };
          else {
            const date = parseTodoistDate(ds, exportDate);
            if (date) due = { date, string: ds, recurring: false };
            else warnings.push(`could not parse date "${ds}" of "${r.CONTENT}"; kept in the description`);
          }
        }
        const task: ImportedTask = {
          id: stableId(fp.id, 'task', r.CONTENT, rowIndex), content: r.CONTENT,
          description: r.DESCRIPTION + (ds && !due ? `\n\nTodoist date: ${ds}` : ''),
          projectId: fp.id, sectionId: section?.id || null, parentId: parent?.id || null, order: ++order,
          priority: [1, 2, 3, 4].includes(+r.PRIORITY) ? +r.PRIORITY : 4,
          due, deadline: /^\d{4}-\d{2}-\d{2}/.test(r.DEADLINE) ? r.DEADLINE.slice(0, 10) : null,
          comments: [], createdAt: exportAt, updatedAt: exportAt,
        };
        stack.length = indent - 1;
        stack[indent - 1] = task;
        tasks.push(task);
        last = task;
      } else if (type === 'note') {
        const c = { text: r.CONTENT, author: r.AUTHOR.replace(/\s*\(\d+\)\s*$/, '') || null, postedAt: r.DATE.replace(/\.\d+Z$/, 'Z') };
        if (last) last.comments.push(c); else warnings.push(`comment without a task in ${fp.name}`);
      } else if (type === 'project_note') {
        project.description = [project.description, r.CONTENT].filter(Boolean).join('\n\n');
      }
    });
  }

  // Changes after the backup (see the private delta file).
  if (delta) {
    const find = (d: DeltaMatch, required = true) => {
      const p = projects.find(x => x.name === d.project);
      const t = p && tasks.find(x => x.projectId === p.id && x.content.startsWith(d.match));
      if (!t && required) warnings.push(`delta: no task "${d.match}" in "${d.project}"`);
      return t;
    };
    const at = delta.asOf ? `${delta.asOf}T12:00:00Z` : exportAt;
    for (const d of delta.remove || []) {
      const t = find(d);
      if (t) tasks.splice(tasks.indexOf(t), 1);
    }
    for (const d of delta.update || []) {
      const t = find(d);
      if (!t) continue;
      if (d.date) t.due = { ...(t.due || { string: '', recurring: false }), date: d.date };
      if (d.date && t.due && !t.due.recurring) t.due.string = fmtShort(d.date);
      if (d.deadline !== undefined) t.deadline = d.deadline;
      if (d.description !== undefined) t.description = d.description;
      t.updatedAt = at;
    }
    for (const d of delta.add || []) {
      const p = projects.find(x => x.name === d.project);
      if (!p) { warnings.push(`delta: no project "${d.project}"`); continue; }
      if (tasks.some(x => x.projectId === p.id && x.content === d.content)) continue;
      tasks.push({
        id: stableId(p.id, 'delta', d.content), content: d.content, description: d.description || '', projectId: p.id,
        sectionId: null, parentId: null, order: tasks.filter(x => x.projectId === p.id).length + 1, priority: d.priority || 4,
        due: d.date ? { date: d.date, string: fmtShort(d.date), recurring: false } : null, deadline: d.deadline || null,
        comments: [], createdAt: at, updatedAt: at,
      });
    }
  }
  // Files in tree order, so they read like the sidebar.
  const rank = new Map(treeList.map((t, i) => [t.id, i]));
  projects.sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
  const pRank = new Map(projects.map((p, i) => [p.id, i]));
  sections.sort((a, b) => pRank.get(a.projectId)! - pRank.get(b.projectId)! || a.order - b.order);
  tasks.sort((a, b) => pRank.get(a.projectId)! - pRank.get(b.projectId)!); // stable: keeps row order within a project
  return { projects, sections, tasks, warnings };
}

const KEEP = 30 * 864e5; // a date older than `now` by more than this is kept in the file (git only knows the import)

// The imported records -> Space files (storage v3): project folders from the hierarchy, a
// project.yaml (and README.md for a description) each, one .yaml per task, sub-tasks in a folder
// next to their parent. File and folder names come from the titles, so the output is
// deterministic. order: the top-level project names for space.yaml (empty when alphabetical).
export function todoistToFiles({ projects, sections, tasks }: Omit<Imported, 'warnings'>, { space, now = new Date() }: { space: Pick<SpaceFile, 'timezone'>; now?: Date }): { files: { path: string; text: string }[]; order: string[] } {
  const tz = space.timezone || 'UTC';
  const files: { path: string; text: string }[] = [];
  const names = new Map<string, Set<string>>(); // folder -> names taken in it (task files and folders share them)
  const take = (folder: string, base: string) => {
    if (!names.has(folder)) names.set(folder, new Set());
    const set = names.get(folder)!;
    const name = uniqueSlug(base, n => set.has(n));
    set.add(name);
    return `${folder}/${name}`;
  };
  const byOrder = (a: { order: number }, b: { order: number }) => a.order - b.order;
  const older = (iso: string) => (Date.parse(iso) < now.getTime() - KEEP ? localStamp(tz, new Date(iso)).slice(0, 10) : null);

  // Projects: folders from the parent tree; the Inbox is inbox/.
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
  // Order lists only where the order differs from the alphabetical one (as dodo reads them).
  const orderList = (list: ImportedProject[]) => {
    const ordered = [...list].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
    const alpha = [...list].sort((a, b) => a.name.localeCompare(b.name));
    return ordered.every((p, i) => p === alpha[i]) ? [] : ordered.map(p => folder.get(p.id)!.slice(folder.get(p.id)!.lastIndexOf('/') + 1));
  };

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
    const description = (p.description || '').trim();
    if (isInbox && !secs.length && !description && !p.favorite) continue; // the Inbox needs no project.yaml
    const dir = folder.get(p.id)!;
    const file: ProjectFile = {
      path: dir, extra: {}, title: isInbox ? (p.name === 'Inbox' ? 'Inbox' : p.name) : p.name, color: p.color || 'charcoal',
      favorite: p.favorite, collapsed: p.collapsed, sections: secs.map(s => sectionName.get(s.id)!),
      collapsed_sections: secs.filter(s => s.collapsed).map(s => sectionName.get(s.id)!),
      order: isInbox ? [] : orderList(kids.get(p.id) || []), deleted: null, description, _readme: '',
    };
    if (description) files.push({ path: dir + '/README.md', text: description + '\n' });
    files.push({ path: dir + '/project.yaml', text: serializeProject(file) });
  }

  // Tasks: parents before children, siblings by order.
  const taskPath = new Map<string, string>();
  const byParent = Map.groupBy(tasks, t => (t.parentId && tasks.some(x => x.id === t.parentId) ? t.parentId : null));
  const writeTasks = (parentId: string | null) => {
    for (const t of (byParent.get(parentId) || []).sort(byOrder)) {
      const p = take(parentId ? taskPath.get(parentId)! : folder.get(t.projectId) || 'inbox', slugify(t.content)); // parents are written first
      taskPath.set(t.id, p);
      files.push({
        path: p + '.yaml',
        text: serializeTask({
          path: p, extra: {}, title: t.content.replace(/\s*\n\s*/g, ' ').trim(), description: t.description.trim(), name: null, who: null,
          at: null, cadence: null, aim: null, days: [], slot: null, effort: null, rotate: null, until: null, remind: [], remindAt: null, google: {}, ticks: [], size: null,
          due: t.due?.date ?? null, repeat: t.due?.recurring ? t.due.string : null,
          priority: ([1, 2, 3, 4].includes(t.priority) ? t.priority : 4) as 1 | 2 | 3 | 4,
          section: !parentId && t.sectionId ? sectionName.get(t.sectionId) ?? null : null,
          deadline: t.deadline, source: 'Todoist', done: null,
          createdFile: older(t.createdAt), updatedFile: older(t.updatedAt),
          comments: t.comments.map(c => ({ at: localStamp(tz, new Date(c.postedAt)), author: c.author || '', text: c.text.trim() })),
        }),
      });
      writeTasks(t.id);
    }
  };
  writeTasks(null);
  return { files, order: orderList(kids.get(null) || []) };
}

function fmtShort(date: string) {
  const d = fromYmd(date);
  return `${d.getDate()} ${MON_SHORT[d.getMonth()]} ${d.getFullYear()}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (k: string) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : undefined; };
  const dir = args[0] && path.resolve(args[0]);
  if (!dir || !fs.existsSync(path.join(dir, 'space.yaml'))) {
    console.error('Usage: node scripts/import-todoist.ts <space-dir> [--from <dir>] [--commit]\n(the Space must exist: see scripts/init-space.ts)');
    process.exit(1);
  }
  const from = path.resolve(opt('from') || path.join(dir, 'import/todoist'));
  const files = fs.readdirSync(from);
  const zip = files.find(f => f.endsWith('.zip'));
  if (!zip) { console.error(`No backup zip in ${from}`); process.exit(1); }
  const zipPath = path.join(from, zip);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-import-'));
  execFileSync('unzip', ['-q', '-o', zipPath, '-d', tmp]); // file names contain [ ], so extract all
  const csvFiles = fs.readdirSync(tmp).filter(n => n.endsWith('.csv')).sort()
    .map(name => ({ name, text: fs.readFileSync(path.join(tmp, name), 'utf8') }));
  fs.rmSync(tmp, { recursive: true, force: true });
  // The tree and delta files are written by hand for the import (scripts/todoist-backup-format.md): taken as they are.
  const read = (f: string): unknown => (files.includes(f) ? JSON.parse(fs.readFileSync(path.join(from, f), 'utf8')) : null);
  const deltaFile = files.filter(f => /^delta-.*\.json$/.test(f)).sort().pop();
  // "Todoist backup 2026-11-23 1021 UTC.zip" -> 2026-11-23T10:21:00Z
  const m = /(\d{4}-\d{2}-\d{2}) (\d{2})(\d{2})/.exec(zip);
  const exportAt = m ? `${m[1]}T${m[2]}:${m[3]}:00Z` : new Date().toISOString().replace(/\.\d+Z$/, 'Z');

  const r = importTodoist({ csvFiles, tree: read('todoist-projects-tree.json') as TodoistTree | null, delta: deltaFile ? read(deltaFile) as TodoistDelta | null : undefined, exportAt });
  const space = parseSpace(fs.readFileSync(path.join(dir, 'space.yaml'), 'utf8'));
  for (const d of ['inbox', 'projects']) fs.rmSync(path.join(dir, d), { recursive: true, force: true });
  const out = todoistToFiles(r, { space });
  for (const f of out.files) {
    fs.mkdirSync(path.dirname(path.join(dir, f.path)), { recursive: true });
    fs.writeFileSync(path.join(dir, f.path), f.text);
  }
  fs.writeFileSync(path.join(dir, 'space.yaml'), serializeSpace({ ...space, order: out.order }));
  for (const w of r.warnings) console.warn('! ' + w);
  console.log(`Imported ${r.projects.length} projects, ${r.sections.length} sections, ${r.tasks.length} tasks (${r.tasks.reduce((n, t) => n + t.comments.length, 0)} comments) from ${zip}${deltaFile ? ' + ' + deltaFile : ''}`);
  const errors = validateSpace(dir).filter(e => !e.warning);
  if (errors.length) { console.error(errors.map(e => e.text).join('\n')); process.exit(1); }
  if (args.includes('--commit')) { commitAll(dir, `Import Todoist backup (${zip})`); console.log('Committed.'); }
}
