// Storage v2 file format (Markdown with YAML frontmatter), kept for migrations: v1 -> v2 -> v3
// and the Todoist importer, which builds v2 files and converts them. The live format is
// server/format.ts (v3).
import type { Yaml, YamlMap } from '../../server/types.ts';
import type { Priority } from '../../public/lib/types.ts';

export interface V2Comment {
  at: string;
  author: string;
  text: string;
}

/** The body as read, kept byte for byte while the description (and comments) do not change. */
interface Body {
  text: string;
  key: string;
}

/** A parsed v2 task: the known frontmatter keys (strings as read) plus `extra`. */
export type V2Task = {
  path: string;
  title: string;
  /** 4 = none */
  priority: Priority;
  due?: string | null;
  repeat?: string | null;
  section?: string | null;
  deadline?: string | null;
  assignee?: string | null;
  created?: string | null;
  updated?: string | null;
  done?: string | null;
  order?: Yaml;
  source?: Yaml;
  description: string;
  comments: V2Comment[];
  extra: YamlMap;
  _body?: Body;
};

/** A parsed v2 project (README.md with frontmatter). */
export type V2Project = {
  path: string;
  title: string;
  color: string;
  favorite: boolean;
  collapsed: boolean;
  sections: string[];
  collapsed_sections: string[];
  order?: Yaml;
  deleted?: Yaml;
  description: string;
  extra: YamlMap;
  _body?: Body;
};

/** What serializeTask / serializeProject take: any of the known keys (loosely typed, as the v1
 *  converter builds them), the body parts and `extra`. */
export type V2Item = {
  [key: string]: unknown;
  description?: string;
  comments?: V2Comment[];
  extra?: YamlMap;
  _body?: Body;
};

export interface V2Member {
  [key: string]: unknown;
  email?: unknown;
  name?: unknown;
  role?: unknown;
}

export interface V2Space {
  name?: string;
  color?: Yaml;
  timezone?: Yaml;
  members?: V2Member[];
  extra?: YamlMap;
}

// ---------- YAML subset ----------
// `key: scalar`, flow lists and maps (`[a, b]`, `{type: x, id: "y"}`), block lists (`- a`),
// block lists of flat maps (`- email: …` + indented `name: …`), one level of nested map, comments.

const NUM_RE = /^-?\d+(\.\d+)?$/;

function scalar(s: string): Yaml {
  s = s.trim();
  if (s === '' || s === '~' || s === 'null') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (NUM_RE.test(s)) return Number(s);
  return s;
}

// Remove a trailing " # comment" outside quotes.
function stripComment(line: string) {
  let q: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '\\' && q === '"') i++; else if (c === q) q = null; }
    else if (c === '"' || c === "'") q = c;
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
      const [v, j] = readFlow(s, i + 1);
      out[key] = v;
      i = j;
    }
  }
  let j = i;
  while (j < s.length && !',]}'.includes(s[j])) j++;
  return [scalar(s.slice(i, j)), j];
}

function value(s: string): Yaml {
  s = s.trim();
  if (!/^["'[{]/.test(s)) return scalar(s);
  const [v, end] = readFlow(s, 0);
  if (s.slice(end).trim()) throw new Error(`unexpected text after value: ${s.slice(end).trim()}`);
  return v;
}

const KEY_RE = /^([A-Za-z_][\w-]*)\s*:(?:\s+(.*))?$/;

type Line = { n: number; indent: number; s: string };

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function parseYaml(text: string): YamlMap {
  const lines: Line[] = text.split('\n').map((raw, n) => ({ n: n + 1, indent: raw.match(/^ */)![0].length, s: stripComment(raw).trim() })).filter(l => l.s);
  const out: YamlMap = {};
  const err = (l: Line, msg: string): never => { throw new Error(`line ${l.n}: ${msg}`); };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.indent) err(l, 'unexpected indentation');
    const m = KEY_RE.exec(l.s) || err(l, 'expected "key: value"');
    const rest = m[2] ?? '';
    if (rest) { try { out[m[1]] = value(rest); } catch (e) { err(l, errorText(e)); } continue; }
    const block: Line[] = [];
    while (i + 1 < lines.length && lines[i + 1].indent > 0) block.push(lines[++i]);
    if (!block.length) { out[m[1]] = null; continue; }
    if (block[0].s.startsWith('-')) {
      const items: Yaml[] = [];
      const base = block[0].indent;
      for (const b of block) {
        try {
          if (b.indent === base && b.s.startsWith('-')) {
            const item = b.s.replace(/^-\s*/, '');
            const km = KEY_RE.exec(item);
            items.push(km && !/^["'[{]/.test(item) ? { [km[1]]: km[2] ? value(km[2]) : null } : value(item));
          } else {
            const last = items.at(-1);
            const km = KEY_RE.exec(b.s);
            if (!km || !last || typeof last !== 'object' || Array.isArray(last)) return err(b, 'unsupported nesting');
            last[km[1]] = km[2] ? value(km[2]) : null;
          }
        } catch (e) { if (/^line /.test(errorText(e))) throw e; err(b, errorText(e)); }
      }
      out[m[1]] = items;
    } else {
      const map: YamlMap = {};
      for (const b of block) {
        const km = KEY_RE.exec(b.s) || err(b, 'expected "key: value"');
        try { map[km[1]] = km[2] ? value(km[2]) : null; } catch (e) { err(b, errorText(e)); }
      }
      out[m[1]] = map;
    }
  }
  return out;
}

const RESERVED_PLAIN = /^(true|false|null|~|yes|no|on|off)$/i;

function fmtScalar(v: unknown, flow = false) {
  if (v === null || v === undefined) return 'null';
  if (typeof v !== 'string') return String(v);
  const plain = v !== '' && v === v.trim() && !RESERVED_PLAIN.test(v) && !NUM_RE.test(v)
    && !/^[-?:,[\]{}#&*!|>'"%@`]/.test(v) && !/: |:$| #|[\n\t]/.test(v) && !(flow && /[,[\]{}]/.test(v));
  return plain ? v : JSON.stringify(v);
}

function fmtValue(v: unknown) {
  if (Array.isArray(v)) return '[' + v.map(x => fmtScalar(x, true)).join(', ') + ']';
  if (v && typeof v === 'object') return '{' + Object.entries(v).filter(([, x]) => x !== undefined && x !== null).map(([k, x]) => `${k}: ${fmtScalar(x, true)}`).join(', ') + '}';
  return fmtScalar(v);
}

// Keys in object order; undefined values are skipped. Lists of objects become block lists.
export function dumpYaml(obj: Record<string, unknown>) {
  let out = '';
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (Array.isArray(v) && v.length && v.every((x: unknown) => x && typeof x === 'object' && !Array.isArray(x))) {
      out += `${k}:\n`;
      for (const item of v as object[]) out += Object.entries(item).filter(([, x]) => x !== undefined).map(([ik, x], i) => `${i ? '    ' : '  - '}${ik}: ${fmtValue(x)}\n`).join('');
    } else out += `${k}: ${fmtValue(v)}\n`;
  }
  return out;
}

// ---------- frontmatter ----------
export function splitFrontmatter(text: string): { meta: YamlMap; body: string; hasFrontmatter: boolean } {
  text = text.replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n?---(?:\n|$)/.exec(text);
  if (!m) return { meta: {}, body: text, hasFrontmatter: false };
  return { meta: parseYaml(m[1]), body: text.slice(m[0].length), hasFrontmatter: true };
}

const joinFile = (meta: Record<string, unknown>, body: string) => '---\n' + dumpYaml(meta) + '---\n' + (body ? body.replace(/\n*$/, '\n') : '');

// ---------- slugs ----------
const CYR: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n',
  о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y',
  ь: '', э: 'e', ю: 'yu', я: 'ya',
};

export function slugify(title: unknown, fallback = 'task') {
  let s = [...String(title || '').toLowerCase()].map(c => CYR[c] ?? c).join('');
  s = s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  s = s.replace(/[\s_/-]+/gu, '-').replace(/[^\p{L}\p{N}-]/gu, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (s.length > 60) {
    const cut = s.slice(0, 60);
    s = s[60] === '-' || !cut.includes('-') ? cut : cut.slice(0, cut.lastIndexOf('-'));
    s = s.replace(/-+$/, '');
  }
  if (!s) s = fallback;
  if (s === 'readme' || s === 'index') s += '-1';
  return s;
}

// First free name in a folder: base, base-2, base-3, ... (taken(name) checks files and folders).
export function uniqueSlug(base: string, taken: (name: string) => boolean) {
  if (!taken(base)) return base;
  for (let i = 2; ; i++) if (!taken(`${base}-${i}`)) return `${base}-${i}`;
}

// ---------- tasks ----------
export const TASK_KEYS = ['title', 'due', 'repeat', 'priority', 'section', 'order', 'deadline', 'assignee', 'source', 'created', 'updated', 'done'];
export const PROJECT_KEYS = ['title', 'color', 'order', 'favorite', 'collapsed', 'sections', 'collapsed_sections', 'deleted'];
const SOURCE_KEYS = ['type', 'id', 'url'];
const COMMENTS_HEAD = '## Comments';

const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1);

function splitComments(body: string) {
  const lines = body.split('\n');
  const at = lines.indexOf(COMMENTS_HEAD);
  const desc = (at < 0 ? lines : lines.slice(0, at)).join('\n').replace(/^\n+|\s+$/g, '');
  const comments: V2Comment[] = [];
  if (at >= 0) {
    let cur: V2Comment | null = null;
    for (const line of lines.slice(at + 1)) {
      const m = /^### (.+?)(?: · (.*))?$/.exec(line);
      if (m) { cur = { at: m[1].trim(), author: (m[2] || '').trim(), text: '' }; comments.push(cur); }
      else if (cur) cur.text += line + '\n';
    }
    for (const c of comments) c.text = c.text.replace(/^\n+|\s+$/g, '');
  }
  return { description: desc, comments };
}

const commentsKey = (cs: V2Comment[]) => JSON.stringify(cs.map(c => [c.at, c.author, c.text]));

// path: repo-relative, without ".md".
export function parseTask(text: string, path: string): V2Task {
  const { meta, body } = splitFrontmatter(text);
  const { description, comments } = splitComments(body);
  const extra: YamlMap = {};
  const t: Record<string, unknown> = { path, extra };
  for (const [k, v] of Object.entries(meta)) if (TASK_KEYS.includes(k)) t[k] = v; else extra[k] = v;
  t.title = t.title != null && String(t.title).trim() ? String(t.title) : basename(path).replace(/-/g, ' ');
  for (const k of ['due', 'deadline', 'repeat', 'section', 'assignee', 'created', 'updated', 'done']) if (t[k] != null) t[k] = String(t[k]);
  t.priority = PRIORITIES.includes(t.priority) ? t.priority : 4;
  t.description = description;
  t.comments = comments;
  t._body = { text: body, key: description + '\0' + commentsKey(comments) };
  return t as V2Task;
}

const PRIORITIES: unknown[] = [1, 2, 3, 4];

function taskBody(t: V2Item) {
  if (t._body && t._body.key === t.description + '\0' + commentsKey(t.comments || [])) return t._body.text;
  let body = (t.description || '').replace(/\s+$/, '');
  if (t.comments?.length) {
    body += (body ? '\n\n' : '') + COMMENTS_HEAD + '\n';
    for (const c of t.comments) body += `\n### ${c.at}${c.author ? ' · ' + c.author : ''}\n${c.text.replace(/\s+$/, '')}\n`;
  }
  return body;
}

export function taskMeta(t: V2Item) {
  const m: Record<string, unknown> = {};
  for (const k of TASK_KEYS) {
    const v = t[k];
    if (v === undefined || v === null || v === '') continue;
    if (k === 'priority' && v === 4) continue;
    const src = v as Record<string, unknown>; // a source is a map
    m[k] = k === 'source' ? Object.fromEntries(SOURCE_KEYS.filter(x => src[x] != null && src[x] !== '').map(x => [x, src[x]])) : v;
  }
  if (m.source && !Object.keys(m.source).length) delete m.source;
  const extra = t.extra || {};
  for (const k of Object.keys(extra).sort()) if (!(k in m)) m[k] = extra[k];
  return m;
}

export const serializeTask = (t: V2Item) => joinFile(taskMeta(t), taskBody(t));

// ---------- projects ----------
// path: folder path ("projects/personal/health" or "inbox").
export function parseProject(text: string | null | undefined, path: string): V2Project {
  const { meta, body } = splitFrontmatter(text ?? '');
  const extra: YamlMap = {};
  const p: Record<string, unknown> = { path, extra };
  for (const [k, v] of Object.entries(meta)) if (PROJECT_KEYS.includes(k)) p[k] = v; else extra[k] = v;
  p.title = p.title != null && String(p.title).trim() ? String(p.title) : path === 'inbox' ? 'Inbox' : basename(path);
  p.color = p.color || 'charcoal';
  p.favorite = p.favorite === true;
  p.collapsed = p.collapsed === true;
  p.sections = Array.isArray(p.sections) ? p.sections.map(String) : [];
  p.collapsed_sections = Array.isArray(p.collapsed_sections) ? p.collapsed_sections.map(String) : [];
  const description = p.description = body.replace(/^\n+|\s+$/g, '');
  p._body = { text: body, key: description };
  return p as V2Project;
}

export function projectMeta(p: V2Item) {
  const m: Record<string, unknown> = {};
  for (const k of PROJECT_KEYS) {
    const v = p[k];
    if (v === undefined || v === null || v === '') continue;
    if ((k === 'color' && v === 'charcoal') || ((k === 'favorite' || k === 'collapsed') && v === false)) continue;
    if (Array.isArray(v) && !v.length) continue;
    m[k] = v;
  }
  const extra = p.extra || {};
  for (const k of Object.keys(extra).sort()) if (!(k in m)) m[k] = extra[k];
  return m;
}

export function serializeProject(p: V2Item) {
  const body = p._body && p._body.key === p.description ? p._body.text : (p.description || '');
  return joinFile(projectMeta(p), body);
}

// ---------- space.yaml ----------
export function parseSpace(text: string) {
  const s = parseYaml(text);
  return { name: String(s.name ?? ''), color: s.color || 'charcoal', timezone: s.timezone || 'UTC', members: Array.isArray(s.members) ? s.members : [], extra: Object.fromEntries(Object.entries(s).filter(([k]) => !['name', 'color', 'timezone', 'members'].includes(k))) };
}

export function serializeSpace(s: V2Space) {
  return dumpYaml({
    name: s.name, color: s.color, timezone: s.timezone,
    members: (s.members || []).map(({ email, name, role, ...rest }) => ({ email, name, role, ...rest })), ...s.extra,
  });
}

// ---------- links ----------
export const LINK_RE = /\[\[([^\]|\n]+?)(\|[^\]\n]*)?\]\]/g;

// Point [[old]] and [[old/...]] at the new path.
export function rewriteLinks(text: string, oldPath: string, newPath: string) {
  return text.replace(LINK_RE, (all, target: string, label: string = '') => {
    const t = target.trim();
    if (t === oldPath) return `[[${newPath}${label}]]`;
    if (t.startsWith(oldPath + '/')) return `[[${newPath}${t.slice(oldPath.length)}${label}]]`;
    return all;
  });
}

// "YYYY-MM-DD HH:MM" in a timezone.
export function localStamp(tz: string, date = new Date()) {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date).replace(',', '');
  } catch { return date.toISOString().slice(0, 16).replace('T', ' '); }
}
