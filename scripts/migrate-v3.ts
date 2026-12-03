#!/usr/bin/env node
// Migrate a Space to storage v3 (plain YAML, docs/storage-format.md) from v2 (Markdown files
// with frontmatter) or v1 (space.json + projects/sections/tasks.json, through v2 in memory).
// Two commits: renames first (so git follows every file), then the new contents.
// Usage: node scripts/migrate-v3.ts <space-dir> [--no-commit]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as v2 from './lib/format-v2.ts';
import { v1ToFiles } from './migrate-v2.ts';
import type { FileText, V1Project, V1Section, V1Space, V1Task } from './migrate-v2.ts';
import type { ProjectFile, TaskFile, Yaml } from '../server/types.ts';
import { serializeTask, serializeProject, parseSpace, serializeSpace, localStamp } from '../server/format.ts';
import { Space } from '../server/store.ts';
import { validateSpace } from './validate.ts';
import { commitAll, TEMPLATE } from './init-space.ts';

const KEEP = 30 * 864e5; // a date older than git's by more than this is kept in the file
const dirOf = (p: string) => p.slice(0, p.lastIndexOf('/'));
const baseOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);

// "Todoist", a URL, or "<type>:<id>".
function sourceOf(v: Yaml | undefined): string | null {
  if (!v || typeof v !== 'object') return v ? String(v) : null;
  const src = v as Record<string, Yaml>; // {type, id, url}
  if (src.url) return String(src.url);
  if (src.type === 'todoist') return 'Todoist';
  return src.id != null ? `${src.type}:${src.id}` : String(src.type || '') || null;
}

// v2 files -> v3 files.
//   files: [{path, text}] with v2 paths (".md" tasks, "<folder>/README.md" projects) under
//          inbox/, projects/, archive/.
//   space: parsed space.yaml; dates: path(v3, ".yaml") -> {created, updated} ISO from git (none
//          for new files); now: Date.
// Returns {files: [{path, text}] (v3), order: [top-level project names] }.
export function v2ToV3(files: FileText[], { space, dates = new Map(), now = new Date() }: {
  space: { timezone?: string; members?: { email?: string; name: string }[] };
  dates?: Map<string, { created: string; updated: string }>;
  now?: Date;
}): { files: FileText[]; order: string[] } {
  const tz = space.timezone || 'UTC';
  const members = space.members || [];
  const memberName = (email: string) => {
    const m = members.find(m => m.email?.toLowerCase() === String(email).toLowerCase());
    return m && members.filter(x => x.name === m.name).length === 1 ? m.name : email;
  };
  // A date is kept in the file only when git cannot know it: well before `than`.
  const older = (iso: string | null | undefined, than: string) => (iso && Date.parse(iso) < Date.parse(than) - KEEP ? localStamp(tz, new Date(iso)).slice(0, 10) : null);
  const nowIso = now.toISOString();
  const out: FileText[] = [];
  const projects: { v3: ProjectFile; path: string; title: string; order: Yaml | undefined }[] = []; // for order lists

  for (const f of files) {
    if (f.path.endsWith('/README.md')) {
      const folder = dirOf(f.path);
      const p = v2.parseProject(f.text, folder);
      const v3: ProjectFile = {
        path: folder, extra: p.extra, title: p.title, color: p.color, favorite: p.favorite, collapsed: p.collapsed,
        sections: p.sections, collapsed_sections: p.collapsed_sections, order: [],
        deleted: p.deleted ? localStamp(tz, new Date(String(p.deleted))) : null,
        description: p.description, _readme: '', // the README is written apart
      };
      projects.push({ v3, path: folder, title: p.title, order: p.order });
      if (p.description) out.push({ path: folder + '/README.md', text: p.description.replace(/\s+$/, '') + '\n' });
      continue;
    }
    const rel = f.path.slice(0, -3);
    const t = v2.parseTask(f.text, rel);
    const git = dates.get(rel + '.yaml') || { created: nowIso, updated: nowIso };
    const extra = { ...t.extra };
    delete extra.order;
    const v3: TaskFile = {
      path: rel, extra, title: t.title, due: t.due ?? null, repeat: t.repeat ?? null, priority: t.priority, section: t.section ?? null,
      deadline: t.deadline ?? null, assignee: t.assignee ? [memberName(t.assignee)] : [], source: sourceOf(t.source), // one name is written as a plain value
      done: t.done ? localStamp(tz, new Date(t.done)) : null,
      createdFile: older(t.created, git.created),
      updatedFile: older(t.updated, nowIso),
      description: t.description, comments: t.comments,
    };
    out.push({ path: rel + '.yaml', text: serializeTask(v3) });
  }

  // Order lists: only where the order differs from the alphabetical one.
  const live = projects.filter(p => !p.path.startsWith('archive/'));
  const listFor = (parent: string) => {
    const kids = live.filter(p => dirOf(p.path) === parent);
    const byOrder = [...kids].sort((a, b) => Number(a.order ?? Infinity) - Number(b.order ?? Infinity) || a.title.localeCompare(b.title));
    const alpha = [...kids].sort((a, b) => a.title.localeCompare(b.title));
    return byOrder.every((p, i) => p === alpha[i]) ? [] : byOrder.map(p => baseOf(p.path));
  };
  for (const p of projects) {
    if (!p.path.startsWith('archive/')) p.v3.order = listFor(p.path);
    out.push({ path: p.path + '/project.yaml', text: serializeProject(p.v3) });
  }
  return { files: out, order: listFor('projects') };
}

// v2 files of a Space directory: tasks and project READMEs under inbox/, projects/, archive/.
function readV2(dir: string) {
  const files: FileText[] = [];
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const sub = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(sub);
      else if (e.name.endsWith('.md')) {
        const text = fs.readFileSync(path.join(dir, sub), 'utf8');
        if (e.name !== 'README.md' || text.startsWith('---\n')) files.push({ path: sub, text });
      }
    }
  };
  for (const root of ['inbox', 'projects', 'archive']) if (fs.existsSync(path.join(dir, root))) walk(root);
  return files;
}

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=dodo-bot', '-c', 'user.email=dodo-bot@users.noreply.github.com', '-c', 'core.quotepath=off', ...args], { cwd: dir, encoding: 'utf8' });

export async function migrate(dir: string, { commit = true }: { commit?: boolean } = {}) {
  const exists = (f: string) => fs.existsSync(path.join(dir, f));
  if (exists('space.json')) { // v1: write v2 files first (not committed separately)
    // The v1 JSON files were written by dodo itself: taken as they are.
    const read = (f: string): unknown => (exists(f) ? JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) : []);
    const space = JSON.parse(fs.readFileSync(path.join(dir, 'space.json'), 'utf8')) as V1Space;
    if (exists('inbox') || exists('projects')) throw new Error(`${dir}: both space.json and inbox/ or projects/`);
    const r = v1ToFiles({ space, projects: read('projects.json') as V1Project[], sections: read('sections.json') as V1Section[], tasks: read('tasks.json') as V1Task[] });
    for (const f of r.files) { fs.mkdirSync(path.dirname(path.join(dir, f.path)), { recursive: true }); fs.writeFileSync(path.join(dir, f.path), f.text); }
    fs.writeFileSync(path.join(dir, 'space.yaml'), r.spaceYaml);
    for (const f of ['space.json', 'projects.json', 'sections.json', 'tasks.json']) fs.rmSync(path.join(dir, f), { force: true });
  }
  if (!exists('space.yaml')) throw new Error(`${dir}: no space.yaml`);
  const files = readV2(dir);
  if (!files.length) { // nothing to convert: an empty Space, or already v3
    const v3 = ['inbox', 'projects'].some(r => exists(r) && fs.readdirSync(path.join(dir, r), { recursive: true }).some(f => String(f).endsWith('.yaml')));
    if (v3) throw new Error(`${dir}: already storage v3`);
  }
  const tracked = new Set(git(dir, 'ls-files').split('\n'));

  // 1. Renames: X.md -> X.yaml, <project>/README.md -> <project>/project.yaml.
  const target = (p: string) => (p.endsWith('/README.md') ? dirOf(p) + '/project.yaml' : p.slice(0, -3) + '.yaml');
  for (const f of files) {
    if (tracked.has(f.path)) git(dir, 'mv', f.path, target(f.path));
    else fs.renameSync(path.join(dir, f.path), path.join(dir, target(f.path)));
  }
  if (commit && files.length) {
    git(dir, 'add', '-A', '--', ...['inbox', 'projects', 'archive'].filter(exists));
    git(dir, 'commit', '-q', '-m', 'Storage v3: rename files (contents follow in the next commit)');
  }

  // 2. Contents.
  const space = parseSpace(fs.readFileSync(path.join(dir, 'space.yaml'), 'utf8'));
  const tasks = files.filter(f => !f.path.endsWith('/README.md')).map(f => target(f.path));
  const dates = await new Space({ id: 'migrate', path: dir }).gitDates(tasks).catch(() => new Map());
  const r = v2ToV3(files, { space, dates });
  for (const f of r.files) fs.writeFileSync(path.join(dir, ...f.path.split('/')), f.text);
  fs.writeFileSync(path.join(dir, 'space.yaml'), serializeSpace({ ...space, order: r.order }));
  fs.copyFileSync(path.join(TEMPLATE, 'AGENTS.md'), path.join(dir, 'AGENTS.md'));
  const errors = validateSpace(dir).filter(e => !e.warning);
  if (commit && !errors.length && git(dir, 'status', '--porcelain')) commitAll(dir, 'Migrate to storage v3');
  return { tasks: tasks.length, projects: files.length - tasks.length, errors };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dir = args.find(a => !a.startsWith('--'));
  if (!dir) { console.error('Usage: node scripts/migrate-v3.ts <space-dir> [--no-commit]'); process.exit(1); }
  try {
    const r = await migrate(path.resolve(dir), { commit: !args.includes('--no-commit') });
    console.log(`Migrated ${dir}: ${r.projects} projects, ${r.tasks} tasks`);
    if (r.errors.length) { console.error(r.errors.map(e => '  ' + e.text).join('\n')); console.error('Validation failed: contents not committed.'); process.exit(1); }
    console.log(args.includes('--no-commit') ? 'Not committed (--no-commit).' : 'Committed "Migrate to storage v3".');
  } catch (e) { console.error(e instanceof Error ? e.message : e); process.exit(1); }
}
