#!/usr/bin/env node
// Validate a Space repo in storage v3 (docs/storage-format.md): task and project files against
// the JSON Schemas, folder structure, sections, file names and [[links]]. Run it before
// committing direct edits to a Space (also as `npx -p github:fedor57/dodo dodo-validate .`).
// Usage: node scripts/validate.ts [space-dir] [--fix]   (--fix rewrites files in canonical form:
// key order, defaults removed)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { names, parseProject, parseSpace, serializeProject, serializeSpace, slugify, LINK_RE } from '../server/format.ts';
import { parseYaml } from '../server/yaml.ts';
import { parseTask, serializeTask } from '../server/kinds/task.ts';
import { parseRecurrence } from '../shared/dates.ts';
import { parseAt, parseCadence, parseAim, parseEffort, parseDays, periodKind, slotNames } from '../shared/rhythm.ts';
import { SAFE_NAME } from '../server/store.ts';
import type { Dirent } from 'node:fs';
import { splitRef } from '../shared/ids.ts';
import { goalName, goalPath, parseGoal, serializeGoal } from '../server/kinds/goal.ts';
import { parsePlan } from '../server/kinds/plan.ts';
import type { GoalFile, ProjectFile, SpaceFile, TaskFile, Yaml } from '../server/types.ts';

/** The JSON Schema subset check() understands. */
export interface Schema {
  type?: string | string[];
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean | Schema;
  items?: Schema;
  pattern?: string;
  minLength?: number;
}

export interface Problem {
  text: string;
  warning?: true;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
// A YAML mapping's keys (a parsed file is a mapping; anything else has none).
const asMap = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

const SCHEMAS = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'schemas');
const schema = (name: string) => JSON.parse(fs.readFileSync(path.join(SCHEMAS, `${name}.schema.json`), 'utf8')) as Schema;

// Minimal JSON Schema subset: type, enum, required, properties, additionalProperties (false, or a schema for the values),
// items, pattern, minLength.
export function check(schema: Schema, value: unknown, at = '$', errors: string[] = []): string[] {
  const types = ([] as string[]).concat(schema.type || []);
  const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
  if (types.length && !types.some(t => t === typeOf(value) || (t === 'number' && typeof value === 'number'))) {
    errors.push(`${at}: expected ${types.join('|')}, got ${typeOf(value)}`);
    return errors;
  }
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${at}: must be one of ${schema.enum.join(', ')}`);
  if (typeof value === 'string') {
    if (schema.minLength && value.length < schema.minLength) errors.push(`${at}: too short`);
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) errors.push(`${at}: does not match ${schema.pattern}`);
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const k of schema.required || []) if (!(k in value)) errors.push(`${at}: missing "${k}"`);
    for (const [k, v] of Object.entries(value)) {
      const sub = schema.properties?.[k];
      if (sub) check(sub, v, `${at}.${k}`, errors);
      else if (schema.additionalProperties === false) errors.push(`${at}: unknown key "${k}"`);
      else if (typeof schema.additionalProperties === 'object') check(schema.additionalProperties, v, `${at}.${k}`, errors);
    }
  }
  const items = schema.items;
  if (Array.isArray(value) && items) value.forEach((v: unknown, i) => check(items, v, `${at}[${i}]`, errors));
  return errors;
}

const IGNORED = new Set(['.git', '.github', 'import', 'node_modules']);

// Returns [{text, warning?}]. Warnings do not fail CI.
export function validateSpace(dir: string, { fix = false }: { fix?: boolean } = {}): Problem[] {
  const out: Problem[] = [];
  const error = (text: string) => out.push({ text });
  const warn = (text: string) => out.push({ text, warning: true });
  const abs = (rel: string) => path.join(dir, ...rel.split('/'));
  const read = (rel: string) => fs.readFileSync(abs(rel), 'utf8');
  const exists = (rel: string) => fs.existsSync(abs(rel));
  const isDir = (rel: string) => exists(rel) && fs.statSync(abs(rel)).isDirectory();
  const ls = (rel: string): Dirent[] => (isDir(rel) ? fs.readdirSync(abs(rel), { withFileTypes: true }) : []);
  const S = { task: schema('task'), project: schema('project'), space: schema('space'), goal: schema('goal') };

  // space.yaml
  let members = new Set<string>();
  if (!exists('space.yaml')) error('space.yaml: missing');
  else {
    try {
      const text = read('space.yaml');
      const raw: unknown = parseYaml(text);
      for (const e of check(S.space, raw)) error(`space.yaml ${e}`);
      const list = asMap(raw).members || [];
      if (!Array.isArray(list)) throw new TypeError('members is not a list');
      members = new Set(list.flatMap((m: unknown) => { const x = asMap(m); return [String(x.email || '').toLowerCase(), String(x.name || '').toLowerCase()]; }));
      const canon = serializeSpace(parseSpace(text));
      if (fix && canon !== text) fs.writeFileSync(abs('space.yaml'), canon);
    } catch (e) { error(`space.yaml: ${errorText(e)}`); }
  }

  // Projects and tasks.
  const targets = new Set(['inbox']); // valid link targets
  const fixFile = (rel: string, text: string, canon: string) => { if (fix && canon !== text) fs.writeFileSync(abs(rel), canon); };

  let space: SpaceFile | null = null;
  try { space = parseSpace(read('space.yaml')); } catch { /* reported above */ }
  const tz = space?.timezone || 'UTC';

  const checkTask = (rel: string, project: ProjectFile) => {
    const file = rel + '.yaml';
    let text: string, raw: Record<string, unknown>;
    try { text = read(file); raw = asMap(parseYaml(text)); } catch (e) { error(`${file}: ${errorText(e)}`); return; }
    for (const e of check(S.task, raw)) error(`${file} ${e}`);
    let t: TaskFile;
    try { t = parseTask(text, rel, tz); } catch (e) { error(`${file}: ${errorText(e)}`); return; }
    if (t.section && !project.sections.includes(t.section)) error(`${file}: section "${t.section}" is not in ${project.path}/project.yaml sections`);
    if (members.size && Array.isArray(t.who)) for (const a of t.who) if (!members.has(a.toLowerCase())) error(`${file}: who: ${a} is not a member`);
    if (members.size) for (const a of t.remind) if (!members.has(a.toLowerCase())) error(`${file}: remind: ${a} is not a member`);
    if (names(raw.remind as Yaml).some(n => n.toLowerCase() === 'all')) warn(`${file}: remind: All is ignored, name the members one by one`);
    // The app keeps a value it cannot read and ignores it: say so here.
    for (const [k, v, ok] of [['at', t.at, parseAt], ['cadence', t.cadence, parseCadence], ['aim', t.aim, parseAim], ['effort', t.effort, parseEffort]] as const) {
      if (v && !ok(v)) warn(`${file}: ${k} "${v}" is not understood`);
    }
    if (t.days.length && !parseDays(t.days)) warn(`${file}: days ${JSON.stringify(t.days)} are not weekdays`);
    if (t.slot && !slotNames(space?.slots ?? {}, space?.slots_weekend ?? {}).includes(t.slot)) warn(`${file}: slot ${t.slot} is not in space.yaml`);
    if (t.repeat && !parseRecurrence(t.repeat)) warn(`${file}: repeat "${t.repeat}" is not understood`);
    if (t.repeat && !t.due) error(`${file}: repeat without due`);
    if (t.ticks.length && !t.repeat && !t.due) warn(`${file}: ticks without due`);
    if (raw.title == null) warn(`${file}: no title (the file name is used)`);
    const name = rel.slice(rel.lastIndexOf('/') + 1);
    if (!SAFE_NAME.test(name)) error(`${file}: unsupported characters in the file name (use letters, digits and "-"); the app skips it`);
    if (raw.title != null && !new RegExp(`^${slugify(t.title)}(-\\d+)?$`).test(name)) warn(`${file}: file name does not match the title (expected ${slugify(t.title)}.yaml)`);
    fixFile(file, text, serializeTask(t));
  };

  // A folder of tasks: task files, their sub-task folders, child projects.
  const walkTasks = (rel: string, project: ProjectFile, isProject: boolean) => {
    const entries = ls(rel);
    const tasks = new Set(entries.filter(e => e.isFile() && e.name.endsWith('.yaml') && e.name !== 'project.yaml').map(e => e.name.slice(0, -5)));
    for (const t of tasks) { targets.add(`${rel}/${t}`); checkTask(`${rel}/${t}`, project); }
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.md') && e.name !== 'README.md' && /^---\n/.test(read(`${rel}/${e.name}`))) error(`${rel}/${e.name}: Markdown with frontmatter is not a task: tasks are .yaml files`);
      if (!e.isDirectory()) continue;
      const sub = `${rel}/${e.name}`;
      if (tasks.has(e.name)) {
        if (exists(sub + '/project.yaml')) error(`${sub}/project.yaml: a sub-task folder cannot be a project (rename the folder or ${sub}.yaml)`);
        walkTasks(sub, project, false);
      } else if (isProject && exists(sub + '/project.yaml')) walkProject(sub);
      else if (ls(sub).some(x => x.name.endsWith('.yaml'))) error(`${sub}/: folder with tasks but no project.yaml and no ${e.name}.yaml next to it`);
    }
  };
  const walkProject = (rel: string) => {
    targets.add(rel);
    let project: ProjectFile;
    const readme = exists(rel + '/README.md') ? read(rel + '/README.md') : '';
    if (exists(rel + '/project.yaml')) {
      const text = read(rel + '/project.yaml');
      try {
        for (const e of check(S.project, parseYaml(text))) error(`${rel}/project.yaml ${e}`);
        project = parseProject(text, rel, readme, tz);
        const dup = project.sections.find((s, i) => project.sections.indexOf(s) !== i);
        if (dup) error(`${rel}/project.yaml: section "${dup}" is listed twice`);
        fixFile(rel + '/project.yaml', text, serializeProject(project));
      } catch (e) { error(`${rel}/project.yaml: ${errorText(e)}`); project = parseProject('', rel); }
    } else project = parseProject('', rel);
    const name = rel.slice(rel.lastIndexOf('/') + 1);
    if (!SAFE_NAME.test(name)) error(`${rel}/: unsupported characters in the folder name (use letters, digits and "-"); the app skips it`);
    const want = slugify(project.title, 'project');
    if (rel !== 'inbox' && name !== want && !new RegExp(`^${want}-\\d+$`).test(name)) warn(`${rel}/: folder name does not match the title (expected ${want})`);
    walkTasks(rel, project, rel !== 'inbox');
  };
  walkProject('inbox');
  for (const e of ls('projects')) {
    const rel = `projects/${e.name}`;
    if (e.isDirectory() && exists(rel + '/project.yaml')) walkProject(rel);
    else if (e.isDirectory()) error(`${rel}/: a project folder needs project.yaml`);
    else if (e.name.endsWith('.yaml')) error(`${rel}: tasks belong in a project folder, not directly in projects/`);
  }

  // Goals: files, the goals they are for, no loops. (Their links are checked with all others.)
  const goals = new Map<string, GoalFile>();
  for (const e of ls('goals')) {
    if (!e.isFile() || !e.name.endsWith('.yaml')) continue;
    const file = `goals/${e.name}`, rel = file.slice(0, -5), name = goalName(rel);
    try {
      const text = read(file), raw = asMap(parseYaml(text));
      for (const x of check(S.goal, raw)) error(`${file} ${x}`);
      const g = parseGoal(text, rel);
      if (raw.notes != null) error(`${file}: notes: a goal has a vision, not notes (the app does not show them)`);
      if (!SAFE_NAME.test(name)) error(`${file}: unsupported characters in the file name (use letters, digits and "-"); the app skips it`);
      if (raw.title == null) warn(`${file}: no title (the file name is used)`);
      else if (!new RegExp(`^${slugify(g.title, 'goal')}(-\\d+)?$`).test(name)) warn(`${file}: file name does not match the title (expected ${slugify(g.title, 'goal')}.yaml)`);
      goals.set(rel, g);
      targets.add(rel);
      fixFile(file, text, serializeGoal(g));
    } catch (err) { error(`${file}: ${errorText(err)}`); }
  }
  for (const g of goals.values()) {
    for (const n of g.for) if (!goals.has(goalPath(n))) error(`${g.path}.yaml: for: no such goal: ${n}`);
    const seen = new Set<string>();
    const walk = (names: string[]): boolean => names.some(n => goalPath(n) === g.path || (!seen.has(n) && !!seen.add(n) && walk(goals.get(goalPath(n))?.for ?? [])));
    if (walk(g.for)) error(`${g.path}.yaml: for: the goal is for itself, through ${g.for.join(', ')}`);
  }

  // Plan files: the name is a period; the goals they name exist.
  for (const e of ls('plan')) {
    if (!e.isFile() || !e.name.endsWith('.yaml')) continue;
    const period = e.name.slice(0, -5);
    if (periodKind(period)) {
      targets.add(`plan/${period}`);
      try { for (const n of parsePlan(read(`plan/${e.name}`), period).goals) if (!goals.has(goalPath(n))) error(`plan/${e.name}: goals: no such goal: ${n}`); } catch (err) { error(`plan/${e.name}: ${errorText(err)}`); }
    } else error(`plan/${e.name}: not a period; the app skips it (a week is named by its Sunday: 2027-01-W1 is the week of January's first Sunday; also 2027-01, 2027-winter, 2027, life)`);
  }

  // Messages, calendar events and archived items are valid link targets too.
  const addTargets = (rel: string) => {
    for (const e of ls(rel)) {
      const sub = `${rel}/${e.name}`;
      if (e.isDirectory()) { targets.add(sub); addTargets(sub); } else if (e.name.endsWith('.yaml') && e.name !== 'project.yaml') targets.add(sub.slice(0, -5));
    }
  };
  for (const dir of ['messages', 'sources', 'archive']) addTargets(dir);

  // A goal's links to other Spaces: those are not here to check.
  const toOtherSpace = (file: string, target: string) => file.startsWith('goals/') && !!splitRef(target).space;
  if ((space?.members.length ?? 0) > 1) for (const g of goals.values()) for (const l of g.links) if (splitRef(l).space) warn(`${g.path}.yaml: links: ${l} is ignored: only a Space of one person can link to another`);

  // [[links]] in every Markdown and YAML file.
  const walkMd = (rel: string) => {
    for (const e of ls(rel || '.')) {
      if (IGNORED.has(e.name)) continue;
      const sub = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walkMd(sub);
      else if (e.name.endsWith('.md') || e.name.endsWith('.yaml')) {
        const text = read(sub).replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, ''); // examples in code are not links
        for (const m of text.matchAll(LINK_RE)) {
          const target = m[1].trim().replace(/\.(yaml|md)$/, '');
          if (!targets.has(target) && !toOtherSpace(sub, target)) warn(`${sub}: broken link [[${m[1]}]]`);
        }
      }
    }
  };
  walkMd('');
  return out;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) { // also when run through an npx symlink
  const args = process.argv.slice(2);
  const dir = path.resolve(args.find(a => !a.startsWith('--')) || '.');
  const all = validateSpace(dir, { fix: args.includes('--fix') });
  const errors = all.filter(x => !x.warning), warnings = all.filter(x => x.warning);
  for (const w of warnings.slice(0, 100)) console.warn('  ! ' + w.text);
  if (errors.length) {
    console.error(`✗ ${dir}: ${errors.length} problem(s)`);
    for (const e of errors.slice(0, 200)) console.error('  ' + e.text);
    process.exit(1);
  }
  console.log(`✓ ${dir} is valid${warnings.length ? ` (${warnings.length} warning${warnings.length > 1 ? 's' : ''})` : ''}`);
}
