// dodo Space storage v3: plain YAML files with content only (docs/storage-format.md).
// Shared by the server and the scripts. No dependencies: a small YAML subset that covers
// what dodo writes and what people usually type by hand.

// ---------- YAML subset ----------
// Block maps and lists (nested by indentation), block scalars (`|`, `|-`, `>`), flow lists and
// maps (`[a, b]`, `{a: 1}`), quoted and plain scalars, comments. Plain keys may contain spaces
// and commas ("Alex, 2026-11-27 15:02: text" is a one-key map).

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
    else if ((c === '"' || c === "'") && (i === 0 || /[\s[{,:]/.test(line[i - 1]))) q = c;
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

function flowValue(s) {
  s = s.trim();
  if (!/^["'[{]/.test(s)) return scalar(s);
  const [v, end] = readFlow(s, 0);
  if (s.slice(end).trim()) throw new Error(`unexpected text after value: ${s.slice(end).trim()}`);
  return v;
}

// "key: rest" -> [key, rest]; null when the text is not a map entry.
function splitKey(s) {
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

const isSeq = s => s === '-' || s.startsWith('- ');

export function parseYaml(text) {
  const raw = text.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  const err = (n, msg) => { throw new Error(`line ${n + 1}: ${msg}`); };
  const peek = () => {
    for (let j = i; j < raw.length; j++) {
      const s = stripComment(raw[j]);
      if (!s.trim()) continue;
      if (/^ *\t/.test(raw[j])) err(j, 'tabs are not allowed for indentation');
      return { n: j, indent: s.match(/^ */)[0].length, s: s.trim() };
    }
    return null;
  };
  const skipTo = L => { i = L.n + 1; };

  function blockScalar(parent, indicator, n) {
    const lines = [];
    while (i < raw.length && (!raw[i].trim() || raw[i].match(/^ */)[0].length > parent)) lines.push(raw[i++]);
    while (lines.length && !lines.at(-1).trim()) { lines.pop(); i--; } // trailing blank lines belong to what follows
    const first = lines.find(l => l.trim());
    if (!first) return '';
    const ind = first.match(/^ */)[0].length;
    lines.forEach((l, k) => { if (l.trim() && l.match(/^ */)[0].length < ind) err(n + 1 + k, 'block text is less indented than its first line'); });
    const body = lines.map(l => (l.trim() ? l.slice(ind) : ''));
    const text = indicator[0] === '>'
      ? body.reduce((acc, l, k) => acc + (k === 0 ? l : l === '' || body[k - 1] === '' ? '\n' + l : ' ' + l), '')
      : body.join('\n');
    return indicator.includes('-') ? text : text + '\n';
  }

  // A value after "key:" or "- ": inline, a block scalar, or a nested block below.
  function valueAfter(rest, parent, n, inMap) {
    if (/^[|>][+-]?$/.test(rest)) return blockScalar(parent, rest, n);
    if (rest !== '') { try { return flowValue(rest); } catch (e) { err(n, e.message); } }
    const L = peek();
    if (L && L.indent > parent) return isSeq(L.s) ? seq(L.indent) : map(L.indent, {});
    if (L && inMap && L.indent === parent && isSeq(L.s)) return seq(parent);
    return null;
  }

  function map(ind, out) {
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

  function seq(ind) {
    const out = [];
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

function fmtScalar(v, flow = false) {
  if (v === null || v === undefined) return 'null';
  if (typeof v !== 'string') return String(v);
  const plain = v !== '' && v === v.trim() && !RESERVED_PLAIN.test(v) && !NUM_RE.test(v)
    && !/^[-?:,[\]{}#&*!|>'"%@`]/.test(v) && !/: |:$| #|[\n\t]/.test(v) && !(flow && /[,[\]{}]/.test(v));
  return plain ? v : JSON.stringify(v);
}

const fmtKey = k => (k && !/^[-?:,[\]{}#&*!|>'"%@`\s]/.test(k) && !/: |:$| #|[\n\t]|\s$/.test(k) ? k : JSON.stringify(k));

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// " |" + indented lines, or null when a block scalar cannot represent the text.
function blockText(v, pad) {
  if (typeof v !== 'string' || !v.includes('\n') || /^[ \n]/.test(v) || /[\t\r]/.test(v)) return null;
  const keep = v.endsWith('\n');
  const body = keep ? v.slice(0, -1) : v;
  if (body.endsWith('\n')) return null; // several trailing newlines: quote instead
  return ` |${keep ? '' : '-'}\n` + body.split('\n').map(l => (l ? pad + l : '')).join('\n') + '\n';
}

function dumpValue(v, indent) {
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
export function dumpYaml(obj, indent = 0) {
  let out = '';
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    out += ' '.repeat(indent) + fmtKey(k) + ':' + dumpValue(v, indent);
  }
  return out;
}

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
  if (s === 'readme' || s === 'index' || (s === 'project' && fallback === 'task')) s += '-1'; // README.md, project.yaml
  return s;
}

// First free name in a folder: base, base-2, base-3, ... (taken(name) checks files and folders).
export function uniqueSlug(base, taken) {
  if (!taken(base)) return base;
  for (let i = 2; ; i++) if (!taken(`${base}-${i}`)) return `${base}-${i}`;
}

// ---------- dates ----------
// In files: "2026-09-25" or "2026-09-25 10:00", local to the Space. In memory a due date with a
// time uses "T" (what the date library and the API use).
const STAMP_RE = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/;

// "YYYY-MM-DD HH:MM" in a timezone.
export function localStamp(tz, date = new Date()) {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date).replace(',', '');
  } catch { return date.toISOString().slice(0, 16).replace('T', ' '); }
}

const isoOf = s => new Date(s.trim().replace(' ', 'T').replace(/\s+(?=[Z+-])/, '')).toISOString().replace(/\.\d{3}Z$/, 'Z');

// A date or stamp as written in a file -> "YYYY-MM-DD" / "YYYY-MM-DD HH:MM" (local). ISO
// values with a zone are converted to the Space's local time. null when it is not a date.
export function normStamp(v, tz = 'UTC') {
  const s = String(v ?? '').trim();
  const m = STAMP_RE.exec(s);
  if (!m) return null;
  if (m[4]) return localStamp(tz, new Date(isoOf(s)));
  return m[2] ? `${m[1]} ${m[2].padStart(2, '0')}:${m[3]}` : m[1];
}

// Local stamp (or date = local midnight) -> ISO UTC "2026-11-27T17:00:00Z".
export function stampToIso(stamp, tz = 'UTC') {
  const s = String(stamp ?? '').trim();
  const m = STAMP_RE.exec(s);
  if (!m) return null;
  if (m[4]) return isoOf(s);
  const wall = Date.UTC(+m[1].slice(0, 4), +m[1].slice(5, 7) - 1, +m[1].slice(8, 10), +(m[2] || 0), +(m[3] || 0));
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

const basename = p => p.slice(p.lastIndexOf('/') + 1);
const str = v => (v === null || v === undefined || v === '' ? null : String(v));
// One name or a list of them -> [names]; a file writes one as a plain value, several as [A, B].
const names = v => [...new Set((Array.isArray(v) ? v : v == null ? [] : [v]).map(x => String(x ?? '').trim()).filter(Boolean))];
const oneOrList = a => (!a?.length ? null : a.length === 1 ? a[0] : a);
const bad = msg => { throw new Error(msg); };

// Priority in a file: p1 / p2 / p3 (1 / 2 / 3 are read too). In memory 1..4 (4 = none).
export function parsePriority(v) {
  const m = /^p?([1-4])$/i.exec(String(v ?? '').trim());
  return m ? +m[1] : 4;
}

// "Alex, 2026-11-27 15:02" -> {author, at}
const COMMENT_HEAD = /^(.*?),?\s*(\d{4}-\d{2}-\d{2}(?: \d{1,2}:\d{2})?)$/;
const trimEnd = s => String(s ?? '').replace(/\s+$/, '');

function parseComments(v) {
  if (!Array.isArray(v)) return [];
  return v.map(c => {
    if (isPlainObject(c) && Object.keys(c).length === 1) {
      const [head, text] = Object.entries(c)[0];
      const m = COMMENT_HEAD.exec(head.trim());
      return { author: m ? m[1].trim() : head.trim(), at: m ? normStamp(m[2]) : '', text: trimEnd(text) };
    }
    return { author: '', at: '', text: trimEnd(c) };
  });
}

// text: a task .yaml file; path: repo-relative without ".yaml"; tz: the Space timezone.
// In memory: due "YYYY-MM-DD[THH:MM]"; done / createdFile / updatedFile as local stamps (done
// may be `true`: completed, time unknown); priority 1..4; description = notes.
export function parseTask(text, path, tz = 'UTC') {
  const y = parseYaml(text);
  const t = { path, extra: {} };
  for (const [k, v] of Object.entries(y)) if (!TASK_KEYS.includes(k)) t.extra[k] = v;
  const date = (k, v) => normStamp(v, tz) || bad(`${k}: not a date: ${v}`);
  t.title = str(y.title)?.trim() || basename(path).replace(/-/g, ' ');
  t.due = y.due != null ? date('due', y.due).replace(' ', 'T') : null;
  t.repeat = str(y.repeat);
  t.priority = parsePriority(y.priority);
  t.section = str(y.section);
  t.deadline = y.deadline != null ? date('deadline', y.deadline).slice(0, 10) : null;
  t.assignee = names(y.assignee); // the people taking part; one shared done
  t.source = str(y.source);
  t.done = y.done === true ? true : y.done != null && y.done !== false ? date('done', y.done) : null;
  t.createdFile = y.created != null ? date('created', y.created) : null;
  t.updatedFile = y.updated != null ? date('updated', y.updated) : null;
  t.description = trimEnd(str(y.notes));
  t.comments = parseComments(y.comments);
  return t;
}

const multiline = s => (s.includes('\n') ? s + '\n' : s);

export function taskMeta(t) {
  const m = {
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

export const serializeTask = t => dumpYaml(taskMeta(t));

// ---------- projects ----------
// path: folder path ("projects/personal/health" or "inbox"); text: its project.yaml (or '');
// readme: README.md next to it (the description, or '').
export function parseProject(text, path, readme = '', tz = 'UTC') {
  const y = parseYaml(text || '');
  const p = { path, extra: {} };
  for (const [k, v] of Object.entries(y)) if (!PROJECT_KEYS.includes(k)) p.extra[k] = v;
  p.title = str(y.title)?.trim() || (path === 'inbox' ? 'Inbox' : basename(path));
  p.color = str(y.color) || 'charcoal';
  p.favorite = y.favorite === true;
  p.collapsed = y.collapsed === true;
  p.sections = Array.isArray(y.sections) ? y.sections.map(String) : [];
  p.collapsed_sections = Array.isArray(y.collapsed_sections) ? y.collapsed_sections.map(String) : [];
  p.order = Array.isArray(y.order) ? y.order.map(String) : [];
  p.deleted = y.deleted != null ? normStamp(y.deleted, tz) || String(y.deleted) : null;
  p.description = trimEnd(readme);
  p._readme = readme || '';
  return p;
}

export function projectMeta(p) {
  const m = {};
  if (p.title !== (p.path === 'inbox' ? 'Inbox' : basename(p.path))) m.title = p.title;
  if (p.color && p.color !== 'charcoal') m.color = p.color;
  if (p.favorite) m.favorite = true;
  if (p.collapsed) m.collapsed = true;
  for (const k of ['sections', 'collapsed_sections', 'order']) if (p[k]?.length) m[k] = p[k];
  if (p.deleted) m.deleted = p.deleted;
  for (const k of Object.keys(p.extra || {})) if (!(k in m)) m[k] = p.extra[k];
  return m;
}

export const serializeProject = p => dumpYaml(projectMeta(p));

// README.md for a project: the file as it was when the description did not change; null = none.
export function projectReadme(p) {
  if (trimEnd(p._readme) === (p.description || '')) return p._readme || null;
  return p.description ? p.description + '\n' : null;
}

// ---------- space.yaml ----------
const SPACE_KEYS = ['name', 'color', 'timezone', 'members', 'order'];

export function parseSpace(text) {
  const s = parseYaml(text);
  return {
    name: String(s.name ?? ''), color: s.color || 'charcoal', timezone: s.timezone || 'UTC',
    members: Array.isArray(s.members) ? s.members : [],
    order: Array.isArray(s.order) ? s.order.map(String) : [],
    extra: Object.fromEntries(Object.entries(s).filter(([k]) => !SPACE_KEYS.includes(k))),
  };
}

export function serializeSpace(s) {
  return dumpYaml({
    name: s.name, color: s.color, timezone: s.timezone,
    members: (s.members || []).map(({ email, name, role, ...rest }) => ({ email, name, role, ...rest })),
    order: s.order?.length ? s.order : undefined, ...s.extra,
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
