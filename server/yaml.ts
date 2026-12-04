// The YAML subset dodo reads and writes. No dependencies: it covers what dodo writes and what
// people usually type by hand.
import type { Yaml, YamlMap } from './types.ts';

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

export const isPlainObject = (v: unknown): v is YamlMap => v !== null && typeof v === 'object' && !Array.isArray(v);

// " |" + indented lines, or null when a block scalar cannot represent the text.
function blockText(v: Yaml, pad: string): string | null {
  if (typeof v !== 'string' || !v.includes('\n') || /^[ \n]/.test(v) || /[\t\r]/.test(v)) return null;
  const keep = v.endsWith('\n');
  const body = keep ? v.slice(0, -1) : v;
  if (body.endsWith('\n')) return null; // several trailing newlines: quote instead
  return ` |${keep ? '' : '-'}\n` + body.split('\n').map(l => (l ? pad + l : '')).join('\n') + '\n';
}

function dumpValue(v: Yaml, indent: number, block = false): string {
  const pad = ' '.repeat(indent + 2);
  if (Array.isArray(v)) {
    const flat = v.every(x => !isPlainObject(x) && !Array.isArray(x) && !(typeof x === 'string' && x.includes('\n')));
    const flow = '[' + v.map(x => fmtScalar(x, true)).join(', ') + ']';
    if (flat && (!block || !v.length) && (flow.length + indent <= 80 || !v.length)) return ' ' + flow + '\n';
    return '\n' + v.map(x => { // "  - item", nested lines aligned with the item text
      if (isPlainObject(x)) return pad + '- ' + dumpYaml(x, indent + 4).slice(indent + 4);
      return pad + '-' + (blockText(x, pad + '    ') || ' ' + fmtScalar(x) + '\n');
    }).join('');
  }
  if (isPlainObject(v)) return '\n' + dumpYaml(v, indent + 2);
  return blockText(v, pad) || ' ' + fmtScalar(v) + '\n';
}

// Keys in object order; undefined and null values are skipped. Lists are written inline when they
// are short ("[a, b]"), except under the keys in `block`: one item per line.
export function dumpYaml(obj: { [key: string]: Yaml | undefined }, indent = 0, block: ReadonlySet<string> = new Set()): string {
  let out = '';
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    out += ' '.repeat(indent) + fmtKey(k) + ':' + dumpValue(v, indent, block.has(k));
  }
  return out;
}
