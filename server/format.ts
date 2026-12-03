// dodo Space storage v3: plain YAML files with content only (docs/storage-format.md).
// Shared by the server and the scripts. No dependencies: a small YAML subset that covers
// what dodo writes and what people usually type by hand.
import type { Priority } from '../public/lib/types.ts';
import type { Yaml, YamlMap, TaskFile, TaskComment, ProjectFile, SpaceFile, SpaceMember } from './types.ts';

// ---------- YAML subset ----------
// Block maps and lists (nested by indentation), block scalars (`|`, `|-`, `>`), flow lists and
// maps (`[a, b]`, `{a: 1}`), quoted and plain scalars, comments. Plain keys may contain spaces
// and commas ("Alex, 2026-11-27 15:02: text" is a one-key map).

const NUM_RE = /^-?\d+(\.\d+)?$/;

function scalar(s: string): string | number | boolean | null {
  s = s.trim();
  if (s === '' || s === '~' || s === 'null') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (NUM_RE.test(s)) return Number(s);
  return s;
}

// Remove a trailing " # comment" outside quotes.
function stripComment(line: string): string {
  let q: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '\\' && q === '"') i++; else if (c === q) q = null; }
    else if ((c === '"' || c === "'") && (i === 0 || /[\s[{,:]/.test(line[i - 1]))) q = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i).trimEnd();
  }
  return line.trimEnd();
}

function readQuoted(s: string, i: number): [string, number] {
  const q = s[i];
  let out = '';
  for (i++; i < s.length; i++) {
    const c = s[i];
    if (q === "'" && c === "'") { if (s[i + 1] === "'") { out += "'"; i++; continue; } return [out, i + 1]; }
    if (q === '"' && c === '"') return [JSON.parse('"' + out + '"'), i + 1];
    if (q === '"' && c === '\\') { out += c + s[++i]; continue; }
    out += c;
  }
  throw new Error('unterminated quote');
}

function readFlow(s: string, i: number): [Yaml, number] {
  while (s[i] === ' ') i++;
  const c = s[i];
  if (c === '"' || c === "'") return readQuoted(s, i);
  if (c === '[' || c === '{') {
    const list = c === '[';
    const out: Yaml[] | YamlMap = list ? [] : {};
    i++;
    for (;;) {
      while (s[i] === ' ' || s[i] === ',') i++;
      if (i >= s.length) throw new Error(`unterminated ${c}`);
      if (s[i] === (list ? ']' : '}')) return [out, i + 1];
      if (Array.isArray(out)) { const [v, j] = readFlow(s, i); out.push(v); i = j; continue; }
      let key: string;
      if (s[i] === '"' || s[i] === "'") [key, i] = readQuoted(s, i);
      else { const j = s.indexOf(':', i); if (j < 0) throw new Error('expected "key: value"'); key = s.slice(i, j).trim(); i = j; }
      while (s[i] === ' ') i++;
      if (s[i] !== ':') throw new Error('expected ":"');
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw new Error(`key "${key}" is not allowed`);
      const [v, j] = readFlow(s, i + 1);
      out[key] = v;
      i = j;
    }
  }
  let j = i;
  while (j < s.length && !',]}'.includes(s[j])) j++;
  return [scalar(s.slice(i, j)), j];
}

function flowValue(s: string): Yaml {
  s = s.trim();
  if (!/^["'[{]/.test(s)) return scalar(s);
  const [v, end] = readFlow(s, 0);
  if (s.slice(end).trim()) throw new Error(`unexpected text after value: ${s.slice(end).trim()}`);
  return v;
}

// "key: rest" -> [key, rest]; null when the text is not a map entry.
function splitKey(s: string): [string, string] | null {
  if (s[0] === '"' || s[0] === "'") {
    const [k, j] = readQuoted(s, 0);
    const m = /^\s*:(?:\s+(.*))?$/.exec(s.slice(j));
    return m ? [k, m[1] ?? ''] : null;
  }
  if (/^[[{]/.test(s)) return null;
  const m = /:(\s|$)/.exec(s);
  if (!m) return null;
  return [s.slice(0, m.index).trim(), s.slice(m.index + 1).trim()];
}

const isSeq = (s: string): boolean => s === '-' || s.startsWith('- ');

interface Line { n: number; indent: number; s: string }
const indentOf = (l: string): number => /^ */.exec(l)![0].length;

export function parseYaml(text: string): YamlMap {
  const raw = text.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  const err = (n: number, msg: string): never => { throw new Error(`line ${n + 1}: ${msg}`); };
  const peek = (): Line | null => {
    for (let j = i; j < raw.length; j++) {
      const s = stripComment(raw[j]!);
      if (!s.trim()) continue;
      if (/^ *\t/.test(raw[j]!)) err(j, 'tabs are not allowed for indentation');
      return { n: j, indent: indentOf(s), s: s.trim() };
    }
    return null;
  };
  const skipTo = (L: Line): void => { i = L.n + 1; };

  function blockScalar(parent: number, indicator: string, n: number): string {
    const lines: string[] = [];
    while (i < raw.length && (!raw[i]!.trim() || indentOf(raw[i]!) > parent)) lines.push(raw[i++]!);
    while (lines.length && !lines.at(-1)!.trim()) { lines.pop(); i--; } // trailing blank lines belong to what follows
    const first = lines.find(l => l.trim());
    if (!first) return '';
    const ind = indentOf(first);
    lines.forEach((l, k) => { if (l.trim() && indentOf(l) < ind) err(n + 1 + k, 'block text is less indented than its first line'); });
    const body = lines.map(l => (l.trim() ? l.slice(ind) : ''));
    const text = indicator[0] === '>'
      ? body.reduce((acc, l, k) => acc + (k === 0 ? l : l === '' || body[k - 1] === '' ? '\n' + l : ' ' + l), '')
      : body.join('\n');
    return indicator.includes('-') ? text : text + '\n';
  }

  // A value after "key:" or "- ": inline, a block scalar, or a nested block below.
  function valueAfter(rest: string, parent: number, n: number, inMap: boolean): Yaml {
    if (/^[|>][+-]?$/.test(rest)) return blockScalar(parent, rest, n);
    if (rest !== '') { try { return flowValue(rest); } catch (e) { err(n, (e as Error).message); } }
    const L = peek();
    if (L && L.indent > parent) return isSeq(L.s) ? seq(L.indent) : map(L.indent, {});
    if (L && inMap && L.indent === parent && isSeq(L.s)) return seq(parent);
    return null;
  }

  function map(ind: number, out: YamlMap): YamlMap {
    for (let L = peek(); L && L.indent >= ind; L = peek()) {
      if (L.indent > ind) err(L.n, 'unexpected indentation');
      if (isSeq(L.s)) break;
      const kv = splitKey(L.s) || err(L.n, 'expected "key: value"');
      skipTo(L);
      if (kv[0] === '__proto__' || kv[0] === 'constructor' || kv[0] === 'prototype') err(L.n, `key "${kv[0]}" is not allowed`);
      if (Object.hasOwn(out, kv[0])) err(L.n, `duplicate key "${kv[0]}"`);
      out[kv[0]] = valueAfter(kv[1], ind, L.n, true);
    }
    return out;
  }

  function seq(ind: number): Yaml[] {
    const out: Yaml[] = [];
    for (let L = peek(); L && L.indent === ind && isSeq(L.s); L = peek()) {
      skipTo(L);
      const item = L.s.slice(1).trim();
      const col = ind + L.s.length - item.length;
      if (isSeq(item)) err(L.n, 'nested "- -" lists are not supported');
      const kv = item ? splitKey(item) : null;
      if (kv && (kv[0] === '__proto__' || kv[0] === 'constructor' || kv[0] === 'prototype')) err(L.n, `key "${kv[0]}" is not allowed`);
      if (kv) out.push(map(col, { [kv[0]]: valueAfter(kv[1], col, L.n, true) }));
      else out.push(valueAfter(item, ind, L.n, false));
    }
    return out;
  }

  const first = peek();
  if (!first) return {};
  if (first.indent) err(first.n, 'unexpected indentation');
  if (isSeq(first.s)) err(first.n, 'expected "key: value" at the top level');
  const out = map(0, {});
  const rest = peek();
  if (rest) err(rest.n, 'unexpected indentation');
  return out;
}

const RESERVED_PLAIN = /^(true|false|null|~|yes|no|on|off|y|n)$/i;

function fmtScalar(v: Yaml | undefined, flow = false): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v !== 'string') return String(v);
  const plain = v !== '' && v === v.trim() && !RESERVED_PLAIN.test(v) && !NUM_RE.test(v)
    && !/^[-?:,[\]{}#&*!|>'"%@`]/.test(v) && !/: |:$| #|[\n\t]/.test(v) && !(flow && /[,[\]{}]/.test(v));
  return plain ? v : JSON.stringify(v);
}

const fmtKey = (k: string): string => (k && !/^[-?:,[\]{}#&*!|>'"%@`\s]/.test(k) && !/: |:$| #|[\n\t]|\s$/.test(k) ? k : JSON.stringify(k));

const isPlainObject = (v: unknown): v is YamlMap => v !== null && typeof v === 'object' && !Array.isArray(v);

// " |" + indented lines, or null when a block scalar cannot represent the text.
function blockText(v: Yaml, pad: string): string | null {
  if (typeof v !== 'string' || !v.includes('\n') || /^[ \n]/.test(v) || /[\t\r]/.test(v)) return null;
  const keep = v.endsWith('\n');
  const body = keep ? v.slice(0, -1) : v;
  if (body.endsWith('\n')) return null; // several trailing newlines: quote instead
  return ` |${keep ? '' : '-'}\n` + body.split('\n').map(l => (l ? pad + l : '')).join('\n') + '\n';
}

function dumpValue(v: Yaml, indent: number): string {
  const pad = ' '.repeat(indent + 2);
  if (Array.isArray(v)) {
    const flat = v.every(x => !isPlainObject(x) && !Array.isArray(x) && !(typeof x === 'string' && x.includes('\n')));
    const flow = '[' + v.map(x => fmtScalar(x, true)).join(', ') + ']';
    if (flat && (flow.length + indent <= 80 || !v.length)) return ' ' + flow + '\n';
    return '\n' + v.map(x => { // "  - item", nested lines aligned with the item text
      if (isPlainObject(x)) return pad + '- ' + dumpYaml(x, indent + 4).slice(indent + 4);
      return pad + '-' + (blockText(x, pad + '    ') || ' ' + fmtScalar(x) + '\n');
    }).join('');
  }
  if (isPlainObject(v)) return '\n' + dumpYaml(v, indent + 2);
  return blockText(v, pad) || ' ' + fmtScalar(v) + '\n';
}

// Keys in object order; undefined and null values are skipped.
export function dumpYaml(obj: { [key: string]: Yaml | undefined }, indent = 0): string {
  let out = '';
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    out += ' '.repeat(indent) + fmtKey(k) + ':' + dumpValue(v, indent);
  }
  return out;
}

// ---------- slugs ----------
const CYR: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n',
  о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y',
  ь: '', э: 'e', ю: 'yu', я: 'ya',
};

export function slugify(title: string | null | undefined, fallback = 'task'): string {
  let s = [...String(title || '').toLowerCase()].map(c => CYR[c] ?? c).join('');
  s = s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  s = s.replace(/[\s_/-]+/gu, '-').replace(/[^\p{L}\p{N}-]/gu, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (s.length > 60) {
    const cut = s.slice(0, 60);
    s = s[60] === '-' || !cut.includes('-') ? cut : cut.slice(0, cut.lastIndexOf('-'));
    s = s.replace(/-+$/, '');
  }
  if (!s) s = fallback;
  if (s === 'readme' || s === 'index' || (s === 'project' && fallback === 'task')) s += '-1'; // README.md, project.yaml
  return s;
}

// First free name in a folder: base, base-2, base-3, ... (taken(name) checks files and folders).
export function uniqueSlug(base: string, taken: (name: string) => boolean): string {
  if (!taken(base)) return base;
  for (let i = 2; ; i++) if (!taken(`${base}-${i}`)) return `${base}-${i}`;
}

// ---------- dates ----------
// In files: "2026-09-25" or "2026-09-25 10:00", local to the Space. In memory a due date with a
// time uses "T" (what the date library and the API use).
const STAMP_RE = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/;

// "YYYY-MM-DD HH:MM" in a timezone.
export function localStamp(tz: string, date: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date).replace(',', '');
  } catch { return date.toISOString().slice(0, 16).replace('T', ' '); }
}

const isoOf = (s: string): string => new Date(s.trim().replace(' ', 'T').replace(/\s+(?=[Z+-])/, '')).toISOString().replace(/\.\d{3}Z$/, 'Z');

// A date or stamp as written in a file -> "YYYY-MM-DD" / "YYYY-MM-DD HH:MM" (local). ISO
// values with a zone are converted to the Space's local time. null when it is not a date.
export function normStamp(v: unknown, tz = 'UTC'): string | null {
  const s = String(v ?? '').trim();
  const m = STAMP_RE.exec(s);
  if (!m) return null;
  if (m[4]) return localStamp(tz, new Date(isoOf(s)));
  return m[2] ? `${m[1]} ${m[2].padStart(2, '0')}:${m[3]}` : m[1]!;
}

// Local stamp (or date = local midnight) -> ISO UTC "2026-11-27T17:00:00Z".
export function stampToIso(stamp: unknown, tz = 'UTC'): string | null {
  const s = String(stamp ?? '').trim();
  const m = STAMP_RE.exec(s);
  if (!m) return null;
  if (m[4]) return isoOf(s);
  const d = m[1]!;
  const wall = Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), +(m[2] || 0), +(m[3] || 0));
  let t = wall;
  for (let k = 0; k < 2; k++) { // shift by the zone's offset at the guessed instant
    const asUtc = Date.parse(localStamp(tz, new Date(t)).replace(' ', 'T') + ':00Z');
    t = wall - (asUtc - t);
  }
  return new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// ---------- tasks ----------
export const TASK_KEYS = ['title', 'due', 'repeat', 'priority', 'section', 'deadline', 'assignee', 'source', 'done', 'created', 'updated', 'notes', 'comments'];
export const PROJECT_KEYS = ['title', 'color', 'favorite', 'collapsed', 'sections', 'collapsed_sections', 'order', 'deleted'];

const basename = (p: string): string => p.slice(p.lastIndexOf('/') + 1);
const str = (v: Yaml | undefined): string | null => (v === null || v === undefined || v === '' ? null : String(v));
// One name or a list of them -> [names]; a file writes one as a plain value, several as [A, B].
const names = (v: Yaml | undefined): string[] => [...new Set((Array.isArray(v) ? v : v == null ? [] : [v]).map(x => String(x ?? '').trim()).filter(Boolean))];
const oneOrList = (a: string[] | undefined): string | string[] | null => (!a?.length ? null : a.length === 1 ? a[0] : a);
const bad = (msg: string): never => { throw new Error(msg); };

// Priority in a file: p1 / p2 / p3 (1 / 2 / 3 are read too). In memory 1..4 (4 = none).
export function parsePriority(v: unknown): Priority {
  const m = /^p?([1-4])$/i.exec(String(v ?? '').trim());
  return m ? (+m[1]! as Priority) : 4;
}

// "Alex, 2026-11-27 15:02" -> {author, at}
const COMMENT_HEAD = /^(.*?),?\s*(\d{4}-\d{2}-\d{2}(?: \d{1,2}:\d{2})?)$/;
const trimEnd = (s: unknown): string => String(s ?? '').replace(/\s+$/, '');

function parseComments(v: Yaml | undefined): TaskComment[] {
  if (!Array.isArray(v)) return [];
  return v.map(c => {
    if (isPlainObject(c) && Object.keys(c).length === 1) {
      const [head, text] = Object.entries(c)[0]!;
      const m = COMMENT_HEAD.exec(head.trim());
      return { author: m ? m[1]!.trim() : head.trim(), at: m ? normStamp(m[2]) ?? '' : '', text: trimEnd(text) };
    }
    return { author: '', at: '', text: trimEnd(c) };
  });
}

// text: a task .yaml file; path: repo-relative without ".yaml"; tz: the Space timezone.
// In memory: due "YYYY-MM-DD[THH:MM]"; done / createdFile / updatedFile as local stamps (done
// may be `true`: completed, time unknown); priority 1..4; description = notes.
export function parseTask(text: string, path: string, tz = 'UTC'): TaskFile {
  const y = parseYaml(text);
  const extra: YamlMap = {};
  for (const [k, v] of Object.entries(y)) if (!TASK_KEYS.includes(k)) extra[k] = v;
  const date = (k: string, v: Yaml): string => normStamp(v, tz) || bad(`${k}: not a date: ${v}`);
  return {
    path,
    extra,
    title: str(y.title)?.trim() || basename(path).replace(/-/g, ' '),
    due: y.due != null ? date('due', y.due).replace(' ', 'T') : null,
    repeat: str(y.repeat),
    priority: parsePriority(y.priority),
    section: str(y.section),
    deadline: y.deadline != null ? date('deadline', y.deadline).slice(0, 10) : null,
    assignee: names(y.assignee), // the people taking part; one shared done
    source: str(y.source),
    done: y.done === true ? true : y.done != null && y.done !== false ? date('done', y.done) : null,
    createdFile: y.created != null ? date('created', y.created) : null,
    updatedFile: y.updated != null ? date('updated', y.updated) : null,
    description: trimEnd(str(y.notes)),
    comments: parseComments(y.comments),
  };
}

const multiline = (s: string): string => (s.includes('\n') ? s + '\n' : s);

/** The keys of a task file, in file order (null = not written). */
export function taskMeta(t: TaskFile): { [key: string]: Yaml } {
  const m: { [key: string]: Yaml } = {
    title: t.title,
    due: t.due ? t.due.replace('T', ' ') : null,
    repeat: t.repeat || null,
    priority: t.priority >= 1 && t.priority <= 3 ? `p${t.priority}` : null,
    section: t.section || null,
    deadline: t.deadline || null,
    assignee: oneOrList(t.assignee),
    source: t.source || null,
    done: t.done || null,
    created: t.createdFile || null,
    updated: t.updatedFile || null,
  };
  for (const k of Object.keys(t.extra || {})) if (!(k in m)) m[k] = t.extra[k];
  if (t.description) m.notes = multiline(t.description);
  if (t.comments?.length) m.comments = t.comments.map(c => ({ [[c.author, c.at].filter(Boolean).join(', ') || '?']: multiline(c.text) }));
  return m;
}

export const serializeTask = (t: TaskFile): string => dumpYaml(taskMeta(t));

// ---------- projects ----------
// path: folder path ("projects/personal/health" or "inbox"); text: its project.yaml (or '');
// readme: README.md next to it (the description, or '').
export function parseProject(text: string | null, path: string, readme = '', tz = 'UTC'): ProjectFile {
  const y = parseYaml(text || '');
  const extra: YamlMap = {};
  for (const [k, v] of Object.entries(y)) if (!PROJECT_KEYS.includes(k)) extra[k] = v;
  return {
    path,
    extra,
    title: str(y.title)?.trim() || (path === 'inbox' ? 'Inbox' : basename(path)),
    color: str(y.color) || 'charcoal',
    favorite: y.favorite === true,
    collapsed: y.collapsed === true,
    sections: Array.isArray(y.sections) ? y.sections.map(String) : [],
    collapsed_sections: Array.isArray(y.collapsed_sections) ? y.collapsed_sections.map(String) : [],
    order: Array.isArray(y.order) ? y.order.map(String) : [],
    deleted: y.deleted != null ? normStamp(y.deleted, tz) || String(y.deleted) : null,
    description: trimEnd(readme),
    _readme: readme || '',
  };
}

export function projectMeta(p: ProjectFile): { [key: string]: Yaml } {
  const m: { [key: string]: Yaml } = {};
  if (p.title !== (p.path === 'inbox' ? 'Inbox' : basename(p.path))) m.title = p.title;
  if (p.color && p.color !== 'charcoal') m.color = p.color;
  if (p.favorite) m.favorite = true;
  if (p.collapsed) m.collapsed = true;
  for (const k of ['sections', 'collapsed_sections', 'order'] as const) if (p[k]?.length) m[k] = p[k];
  if (p.deleted) m.deleted = p.deleted;
  for (const k of Object.keys(p.extra || {})) if (!(k in m)) m[k] = p.extra[k];
  return m;
}

export const serializeProject = (p: ProjectFile): string => dumpYaml(projectMeta(p));

// README.md for a project: the file as it was when the description did not change; null = none.
export function projectReadme(p: Pick<ProjectFile, '_readme' | 'description'>): string | null {
  if (trimEnd(p._readme) === (p.description || '')) return p._readme || null;
  return p.description ? p.description + '\n' : null;
}

// ---------- space.yaml ----------
const SPACE_KEYS = ['name', 'color', 'timezone', 'members', 'order'];

export function parseSpace(text: string): SpaceFile {
  const s = parseYaml(text);
  return {
    name: String(s.name ?? ''), color: (s.color || 'charcoal') as string, timezone: (s.timezone || 'UTC') as string,
    // Members are checked by scripts/validate.ts (schemas/space.schema.json), not here.
    members: Array.isArray(s.members) ? (s.members as unknown as SpaceMember[]) : [],
    order: Array.isArray(s.order) ? s.order.map(String) : [],
    extra: Object.fromEntries(Object.entries(s).filter(([k]) => !SPACE_KEYS.includes(k))),
  };
}

export function serializeSpace(s: SpaceFile): string {
  return dumpYaml({
    name: s.name, color: s.color, timezone: s.timezone,
    members: (s.members || []).map(({ email, name, role, ...rest }) => ({ email, name, role, ...rest })),
    order: s.order?.length ? s.order : undefined, ...s.extra,
  });
}

// ---------- links ----------
export const LINK_RE = /\[\[([^\]|\n]+?)(\|[^\]\n]*)?\]\]/g;

// Point [[old]] and [[old/...]] at the new path.
export function rewriteLinks(text: string, oldPath: string, newPath: string): string {
  return text.replace(LINK_RE, (all: string, target: string, label = '') => {
    const t = target.trim();
    if (t === oldPath) return `[[${newPath}${label}]]`;
    if (t.startsWith(oldPath + '/')) return `[[${newPath}${t.slice(oldPath.length)}${label}]]`;
    return all;
  });
}
