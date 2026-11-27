#!/usr/bin/env node
// Validate a Space repo in storage v3 (docs/storage-format.md): task and project files against
// the JSON Schemas, folder structure, sections, file names and [[links]]. Run it before
// committing direct edits to a Space (also as `npx -p github:fedor57/dodo dodo-validate .`).
// Usage: node scripts/validate.js [space-dir] [--fix]   (--fix rewrites files in canonical form:
// key order, defaults removed)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseYaml, parseTask, parseProject, parseSpace, serializeTask, serializeProject, serializeSpace, slugify, LINK_RE,
} from '../server/format.js';
import { parseRecurrence } from '../public/lib/dates.js';
import { SAFE_NAME } from '../server/store.js';

const SCHEMAS = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'schemas');
const schema = name => JSON.parse(fs.readFileSync(path.join(SCHEMAS, `${name}.schema.json`), 'utf8'));

// Minimal JSON Schema subset: type, enum, required, properties, additionalProperties:false,
// items, pattern, minLength.
export function check(schema, value, at = '$', errors = []) {
  const types = [].concat(schema.type || []);
  const typeOf = v => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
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
      if (schema.properties?.[k]) check(schema.properties[k], v, `${at}.${k}`, errors);
      else if (schema.additionalProperties === false) errors.push(`${at}: unknown key "${k}"`);
    }
  }
  if (Array.isArray(value) && schema.items) value.forEach((v, i) => check(schema.items, v, `${at}[${i}]`, errors));
  return errors;
}

const IGNORED = new Set(['.git', '.github', 'import', 'node_modules']);

// Returns [{text, warning?}]. Warnings do not fail CI.
export function validateSpace(dir, { fix = false } = {}) {
  const out = [];
  const error = text => out.push({ text });
  const warn = text => out.push({ text, warning: true });
  const abs = rel => path.join(dir, ...rel.split('/'));
  const read = rel => fs.readFileSync(abs(rel), 'utf8');
  const exists = rel => fs.existsSync(abs(rel));
  const isDir = rel => exists(rel) && fs.statSync(abs(rel)).isDirectory();
  const ls = rel => (isDir(rel) ? fs.readdirSync(abs(rel), { withFileTypes: true }) : []);
  const S = { task: schema('task'), project: schema('project'), space: schema('space') };

  // space.yaml
  let members = new Set();
  if (!exists('space.yaml')) error(exists('space.json') ? 'space.json: storage v1, run scripts/migrate-v3.js' : 'space.yaml: missing');
  else {
    try {
      const text = read('space.yaml');
      const raw = parseYaml(text);
      for (const e of check(S.space, raw)) error(`space.yaml ${e}`);
      members = new Set((raw.members || []).flatMap(m => [String(m.email || '').toLowerCase(), String(m.name || '').toLowerCase()]));
      const canon = serializeSpace(parseSpace(text));
      if (fix && canon !== text) fs.writeFileSync(abs('space.yaml'), canon);
    } catch (e) { error(`space.yaml: ${e.message}`); }
  }

  // Projects and tasks.
  const targets = new Set(['inbox']); // valid link targets
  const fixFile = (rel, text, canon) => { if (fix && canon !== text) fs.writeFileSync(abs(rel), canon); };

  let tz = 'UTC';
  try { tz = parseSpace(read('space.yaml')).timezone; } catch { /* reported above */ }

  const checkTask = (rel, project) => {
    const file = rel + '.yaml';
    let text, raw;
    try { text = read(file); raw = parseYaml(text); } catch (e) { error(`${file}: ${e.message}`); return; }
    for (const e of check(S.task, raw)) error(`${file} ${e}`);
    let t;
    try { t = parseTask(text, rel, tz); } catch (e) { error(`${file}: ${e.message}`); return; }
    if (t.section && !project.sections.includes(t.section)) error(`${file}: section "${t.section}" is not in ${project.path}/project.yaml sections`);
    if (t.assignee && members.size && !members.has(t.assignee.toLowerCase())) error(`${file}: assignee ${t.assignee} is not a member`);
    if (t.repeat && !parseRecurrence(t.repeat)) warn(`${file}: repeat "${t.repeat}" is not understood`);
    if (t.repeat && !t.due) error(`${file}: repeat without due`);
    if (raw.title == null) warn(`${file}: no title (the file name is used)`);
    const name = rel.slice(rel.lastIndexOf('/') + 1);
    if (!SAFE_NAME.test(name)) error(`${file}: unsupported characters in the file name (use letters, digits and "-"); the app skips it`);
    if (raw.title != null && !new RegExp(`^${slugify(t.title)}(-\\d+)?$`).test(name)) warn(`${file}: file name does not match the title (expected ${slugify(t.title)}.yaml)`);
    fixFile(file, text, serializeTask(t));
  };

  // A folder of tasks: task files, their sub-task folders, child projects.
  const walkTasks = (rel, project, isProject) => {
    const entries = ls(rel);
    const tasks = new Set(entries.filter(e => e.isFile() && e.name.endsWith('.yaml') && e.name !== 'project.yaml').map(e => e.name.slice(0, -5)));
    for (const t of tasks) { targets.add(`${rel}/${t}`); checkTask(`${rel}/${t}`, project); }
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.md') && e.name !== 'README.md' && /^---\n/.test(read(`${rel}/${e.name}`))) error(`${rel}/${e.name}: a storage v2 task (Markdown with frontmatter); tasks are .yaml files now`);
      if (!e.isDirectory()) continue;
      const sub = `${rel}/${e.name}`;
      if (tasks.has(e.name)) {
        if (exists(sub + '/project.yaml')) error(`${sub}/project.yaml: a sub-task folder cannot be a project (rename the folder or ${sub}.yaml)`);
        walkTasks(sub, project, false);
      } else if (isProject && exists(sub + '/project.yaml')) walkProject(sub);
      else if (ls(sub).some(x => x.name.endsWith('.yaml'))) error(`${sub}/: folder with tasks but no project.yaml and no ${e.name}.yaml next to it`);
    }
  };
  const walkProject = rel => {
    targets.add(rel);
    let project;
    const readme = exists(rel + '/README.md') ? read(rel + '/README.md') : '';
    if (exists(rel + '/project.yaml')) {
      const text = read(rel + '/project.yaml');
      try {
        for (const e of check(S.project, parseYaml(text))) error(`${rel}/project.yaml ${e}`);
        project = parseProject(text, rel, readme, tz);
        const dup = project.sections.find((s, i) => project.sections.indexOf(s) !== i);
        if (dup) error(`${rel}/project.yaml: section "${dup}" is listed twice`);
        fixFile(rel + '/project.yaml', text, serializeProject(project));
      } catch (e) { error(`${rel}/project.yaml: ${e.message}`); project = parseProject('', rel); }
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

  // Archived items are valid link targets too.
  const walkArchive = rel => {
    for (const e of ls(rel)) {
      const sub = `${rel}/${e.name}`;
      if (e.isDirectory()) { targets.add(sub); walkArchive(sub); } else if (e.name.endsWith('.yaml') && e.name !== 'project.yaml') targets.add(sub.slice(0, -5));
    }
  };
  walkArchive('archive');

  // [[links]] in every Markdown and YAML file.
  const walkMd = rel => {
    for (const e of ls(rel || '.')) {
      if (IGNORED.has(e.name)) continue;
      const sub = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walkMd(sub);
      else if (e.name.endsWith('.md') || e.name.endsWith('.yaml')) {
        const text = read(sub).replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, ''); // examples in code are not links
        for (const m of text.matchAll(LINK_RE)) {
          const target = m[1].trim().replace(/\.(yaml|md)$/, '');
          if (!targets.has(target)) warn(`${sub}: broken link [[${m[1]}]]`);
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
