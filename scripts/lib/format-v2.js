// Storage v2 file format (Markdown with YAML frontmatter), kept for migrations: v1 -> v2 -> v3
// and the Todoist importer, which builds v2 files and converts them. The live format is
// server/format.js (v3).

// ---------- YAML subset ----------
// `key: scalar`, flow lists and maps (`[a, b]`, `{type: x, id: "y"}`), block lists (`- a`),
// block lists of flat maps (`- email: …` + indented `name: …`), one level of nested map, comments.

const NUM_RE = /^-?\d+(\.\d+)?$/;

function scalar(s) {
  s = s.trim();
  if (s === '' || s === '~' || s === 'null') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (NUM_RE.test(s)) return Number(s);
  return s;
}

// Remove a trailing " # comment" outside quotes.
function stripComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '\\' && q === '"') i++; else if (c === q) q = null; }
    else if (c === '"' || c === "'") q = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i).trimEnd();
  }
  return line.trimEnd();
}

function readQuoted(s, i) {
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

function readFlow(s, i) {
  while (s[i] === ' ') i++;
  const c = s[i];
  if (c === '"' || c === "'") return readQuoted(s, i);
  if (c === '[' || c === '{') {
    const list = c === '[';
    const out = list ? [] : {};
    i++;
    for (;;) {
      while (s[i] === ' ' || s[i] === ',') i++;
      if (i >= s.length) throw new Error(`unterminated ${c}`);
      if (s[i] === (list ? ']' : '}')) return [out, i + 1];
      if (list) { const [v, j] = readFlow(s, i); out.push(v); i = j; continue; }
      let key;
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

function value(s) {
  s = s.trim();
  if (!/^["'[{]/.test(s)) return scalar(s);
  const [v, end] = readFlow(s, 0);
  if (s.slice(end).trim()) throw new Error(`unexpected text after value: ${s.slice(end).trim()}`);
  return v;
}

const KEY_RE = /^([A-Za-z_][\w-]*)\s*:(?:\s+(.*))?$/;

export function parseYaml(text) {
  const lines = text.split('\n').map((raw, n) => ({ n: n + 1, indent: raw.match(/^ */)[0].length, s: stripComment(raw).trim() })).filter(l => l.s);
  const out = {};
  const err = (l, msg) => { throw new Error(`line ${l.n}: ${msg}`); };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.indent) err(l, 'unexpected indentation');
    const m = KEY_RE.exec(l.s) || err(l, 'expected "key: value"');
    const rest = m[2] ?? '';
    if (rest) { try { out[m[1]] = value(rest); } catch (e) { err(l, e.message); } continue; }
    const block = [];
    while (i + 1 < lines.length && lines[i + 1].indent > 0) block.push(lines[++i]);
    if (!block.length) { out[m[1]] = null; continue; }
    if (block[0].s.startsWith('-')) {
      const items = [];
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
            if (!km || !last || typeof last !== 'object' || Array.isArray(last)) err(b, 'unsupported nesting');
            last[km[1]] = km[2] ? value(km[2]) : null;
          }
        } catch (e) { if (/^line /.test(e.message)) throw e; err(b, e.message); }
      }
      out[m[1]] = items;
    } else {
      const map = {};
      for (const b of block) {
        const km = KEY_RE.exec(b.s) || err(b, 'expected "key: value"');
        try { map[km[1]] = km[2] ? value(km[2]) : null; } catch (e) { err(b, e.message); }
      }
      out[m[1]] = map;
    }
  }
  return out;
}

const RESERVED_PLAIN = /^(true|false|null|~|yes|no|on|off)$/i;

function fmtScalar(v, flow = false) {
  if (v === null || v === undefined) return 'null';
  if (typeof v !== 'string') return String(v);
  const plain = v !== '' && v === v.trim() && !RESERVED_PLAIN.test(v) && !NUM_RE.test(v)
    && !/^[-?:,[\]{}#&*!|>'"%@`]/.test(v) && !/: |:$| #|[\n\t]/.test(v) && !(flow && /[,[\]{}]/.test(v));
  return plain ? v : JSON.stringify(v);
}

function fmtValue(v) {
  if (Array.isArray(v)) return '[' + v.map(x => fmtScalar(x, true)).join(', ') + ']';
  if (v && typeof v === 'object') return '{' + Object.entries(v).filter(([, x]) => x !== undefined && x !== null).map(([k, x]) => `${k}: ${fmtScalar(x, true)}`).join(', ') + '}';
  return fmtScalar(v);
}

// Keys in object order; undefined values are skipped. Lists of objects become block lists.
export function dumpYaml(obj) {
  let out = '';
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (Array.isArray(v) && v.length && v.every(x => x && typeof x === 'object' && !Array.isArray(x))) {
      out += `${k}:\n`;
      for (const item of v) out += Object.entries(item).filter(([, x]) => x !== undefined).map(([ik, x], i) => `${i ? '    ' : '  - '}${ik}: ${fmtValue(x)}\n`).join('');
    } else out += `${k}: ${fmtValue(v)}\n`;
  }
  return out;
}

// ---------- frontmatter ----------
export function splitFrontmatter(text) {
  text = text.replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n?---(?:\n|$)/.exec(text);
  if (!m) return { meta: {}, body: text, hasFrontmatter: false };
  return { meta: parseYaml(m[1]), body: text.slice(m[0].length), hasFrontmatter: true };
}

const joinFile = (meta, body) => '---\n' + dumpYaml(meta) + '---\n' + (body ? body.replace(/\n*$/, '\n') : '');

// ---------- slugs ----------
const CYR = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n',
  о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y',
  ь: '', э: 'e', ю: 'yu', я: 'ya',
};

export function slugify(title, fallback = 'task') {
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
export function uniqueSlug(base, taken) {
  if (!taken(base)) return base;
  for (let i = 2; ; i++) if (!taken(`${base}-${i}`)) return `${base}-${i}`;
}

// ---------- tasks ----------
export const TASK_KEYS = ['title', 'due', 'repeat', 'priority', 'section', 'order', 'deadline', 'assignee', 'source', 'created', 'updated', 'done'];
export const PROJECT_KEYS = ['title', 'color', 'order', 'favorite', 'collapsed', 'sections', 'collapsed_sections', 'deleted'];
const SOURCE_KEYS = ['type', 'id', 'url'];
const COMMENTS_HEAD = '## Comments';

const basename = p => p.slice(p.lastIndexOf('/') + 1);

function splitComments(body) {
  const lines = body.split('\n');
  const at = lines.indexOf(COMMENTS_HEAD);
  const desc = (at < 0 ? lines : lines.slice(0, at)).join('\n').replace(/^\n+|\s+$/g, '');
  const comments = [];
  if (at >= 0) {
    let cur = null;
    for (const line of lines.slice(at + 1)) {
      const m = /^### (.+?)(?: · (.*))?$/.exec(line);
      if (m) { cur = { at: m[1].trim(), author: (m[2] || '').trim(), text: '' }; comments.push(cur); }
      else if (cur) cur.text += line + '\n';
    }
    for (const c of comments) c.text = c.text.replace(/^\n+|\s+$/g, '');
  }
  return { description: desc, comments };
}

const commentsKey = cs => JSON.stringify(cs.map(c => [c.at, c.author, c.text]));

// path: repo-relative, without ".md".
export function parseTask(text, path) {
  const { meta, body } = splitFrontmatter(text);
  const { description, comments } = splitComments(body);
  const t = { path, extra: {} };
  for (const [k, v] of Object.entries(meta)) if (TASK_KEYS.includes(k)) t[k] = v; else t.extra[k] = v;
  t.title = t.title != null && String(t.title).trim() ? String(t.title) : basename(path).replace(/-/g, ' ');
  for (const k of ['due', 'deadline', 'repeat', 'section', 'assignee', 'created', 'updated', 'done']) if (t[k] != null) t[k] = String(t[k]);
  t.priority = [1, 2, 3, 4].includes(t.priority) ? t.priority : 4;
  t.description = description;
  t.comments = comments;
  t._body = { text: body, key: description + '\0' + commentsKey(comments) };
  return t;
}

function taskBody(t) {
  if (t._body && t._body.key === t.description + '\0' + commentsKey(t.comments || [])) return t._body.text;
  let body = (t.description || '').replace(/\s+$/, '');
  if (t.comments?.length) {
    body += (body ? '\n\n' : '') + COMMENTS_HEAD + '\n';
    for (const c of t.comments) body += `\n### ${c.at}${c.author ? ' · ' + c.author : ''}\n${c.text.replace(/\s+$/, '')}\n`;
  }
  return body;
}

export function taskMeta(t) {
  const m = {};
  for (const k of TASK_KEYS) {
    const v = t[k];
    if (v === undefined || v === null || v === '') continue;
    if (k === 'priority' && v === 4) continue;
    m[k] = k === 'source' ? Object.fromEntries(SOURCE_KEYS.filter(x => v[x] != null && v[x] !== '').map(x => [x, v[x]])) : v;
  }
  if (m.source && !Object.keys(m.source).length) delete m.source;
  for (const k of Object.keys(t.extra || {}).sort()) if (!(k in m)) m[k] = t.extra[k];
  return m;
}

export const serializeTask = t => joinFile(taskMeta(t), taskBody(t));

// ---------- projects ----------
// path: folder path ("projects/personal/health" or "inbox").
export function parseProject(text, path) {
  const { meta, body } = splitFrontmatter(text ?? '');
  const p = { path, extra: {} };
  for (const [k, v] of Object.entries(meta)) if (PROJECT_KEYS.includes(k)) p[k] = v; else p.extra[k] = v;
  p.title = p.title != null && String(p.title).trim() ? String(p.title) : path === 'inbox' ? 'Inbox' : basename(path);
  p.color = p.color || 'charcoal';
  p.favorite = p.favorite === true;
  p.collapsed = p.collapsed === true;
  p.sections = Array.isArray(p.sections) ? p.sections.map(String) : [];
  p.collapsed_sections = Array.isArray(p.collapsed_sections) ? p.collapsed_sections.map(String) : [];
  p.description = body.replace(/^\n+|\s+$/g, '');
  p._body = { text: body, key: p.description };
  return p;
}

export function projectMeta(p) {
  const m = {};
  for (const k of PROJECT_KEYS) {
    const v = p[k];
    if (v === undefined || v === null || v === '') continue;
    if ((k === 'color' && v === 'charcoal') || ((k === 'favorite' || k === 'collapsed') && v === false)) continue;
    if (Array.isArray(v) && !v.length) continue;
    m[k] = v;
  }
  for (const k of Object.keys(p.extra || {}).sort()) if (!(k in m)) m[k] = p.extra[k];
  return m;
}

export function serializeProject(p) {
  const body = p._body && p._body.key === p.description ? p._body.text : (p.description || '');
  return joinFile(projectMeta(p), body);
}

// ---------- space.yaml ----------
export function parseSpace(text) {
  const s = parseYaml(text);
  return { name: String(s.name ?? ''), color: s.color || 'charcoal', timezone: s.timezone || 'UTC', members: Array.isArray(s.members) ? s.members : [], extra: Object.fromEntries(Object.entries(s).filter(([k]) => !['name', 'color', 'timezone', 'members'].includes(k))) };
}

export function serializeSpace(s) {
  return dumpYaml({
    name: s.name, color: s.color, timezone: s.timezone,
    members: (s.members || []).map(({ email, name, role, ...rest }) => ({ email, name, role, ...rest })), ...s.extra,
  });
}

// ---------- links ----------
export const LINK_RE = /\[\[([^\]|\n]+?)(\|[^\]\n]*)?\]\]/g;

// Point [[old]] and [[old/...]] at the new path.
export function rewriteLinks(text, oldPath, newPath) {
  return text.replace(LINK_RE, (all, target, label = '') => {
    const t = target.trim();
    if (t === oldPath) return `[[${newPath}${label}]]`;
    if (t.startsWith(oldPath + '/')) return `[[${newPath}${t.slice(oldPath.length)}${label}]]`;
    return all;
  });
}

// "YYYY-MM-DD HH:MM" in a timezone.
export function localStamp(tz, date = new Date()) {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date).replace(',', '');
  } catch { return date.toISOString().slice(0, 16).replace('T', ' '); }
}
