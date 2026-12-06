// Plan lines (docs/storage-format.md, Plan files): day lines and goals. A line is short text that a
// person or an agent writes without a form:
//
//   <what> [@slot | @HH:MM] [+person ...] [effort] [!] [done <stamp> | skipped [reason]] [-- note]
//
// <what> is a path (relative to the Space root without "projects/": "music/piano-practice",
// "inbox/x", "sources/...") or free text. Stamps: "HH:MM" (days), "MM-DD" or "YYYY-MM-DD"
// (goals). Parsing never loses text: a line that clearly tries the syntax and gets
// it wrong is reported as bad and kept raw by the caller.
import { parseEffort } from './rhythm.ts';

export interface PlanLine {
  /** a path (link) or free text */
  what: string;
  link: boolean;
  /** "HH:MM" or a slot name */
  at: string | null;
  /** people named with +, as written; ['all'] for everyone */
  who: string[];
  /** "45m", as written */
  effort: string | null;
  /** a key item (shown in the week strip) */
  key: boolean;
  /** "HH:MM", "MM-DD" or "YYYY-MM-DD": done then */
  done: string | null;
  /** cancelled or not done, with the reason ('' = none given) */
  skipped: string | null;
  note: string | null;
}

/** A line that could not be read: the text as written and why. */
export interface BadLine { raw: string; bad: string }
export const isBad = (x: PlanLine | BadLine): x is BadLine => 'bad' in x;

/** What a line is checked against: the Space's slot names and members' names (any case). */
export interface LineContext { slots?: string[]; members?: string[] }

const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;
const STAMP = /^(?:([01]?\d|2[0-3]):[0-5]\d|(?:\d{4}-)?(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01]))$/;
const PATH = /^[\p{L}\p{N}][\p{L}\p{N}._-]*(\/[\p{L}\p{N}][\p{L}\p{N}._-]*)+$/u;
const padTime = (t: string): string => t.padStart(5, '0');

/** Is this a link target rather than free text? */
export const isPath = (s: string): boolean => PATH.test(s);

export function parsePlanLine(text: string, ctx: LineContext = {}): PlanLine | BadLine {
  const raw = text.replace(/\s+/g, ' ').trim();
  const bad = (why: string): BadLine => ({ raw: text, bad: why });
  if (!raw) return bad('empty line');
  let rest = raw, note: string | null = null, skipped: string | null = null;
  const n = rest.indexOf(' -- ');
  if (n >= 0) { note = rest.slice(n + 4).trim() || null; rest = rest.slice(0, n).trim(); }
  else if (rest.endsWith(' --')) rest = rest.slice(0, -3).trim();
  const sk = /(?:^|\s)skipped(?::?\s+(.*)|:?)$/.exec(rest);
  if (sk) { skipped = (sk[1] || '').trim(); rest = rest.slice(0, sk.index).trim(); }

  const words = rest.split(' ').filter(Boolean);
  const out: PlanLine = { what: '', link: false, at: null, who: [], effort: null, key: false, done: null, skipped, note };
  const slots = ctx.slots?.map(s => s.toLowerCase());
  const members = ctx.members?.map(s => s.toLowerCase());
  // Modifiers are read from the end; the first word that is not one ends them.
  while (words.length > 1) {
    const w = words.at(-1)!;
    if (w === '!') { if (out.key) return bad('"!" twice'); out.key = true; }
    else if (w.startsWith('@') && w.length > 1) {
      if (out.at) return bad(`two places: @${out.at} and ${w}`);
      const v = w.slice(1);
      if (/^\d/.test(v)) { if (!TIME.test(v)) return bad(`not a time: ${w}`); out.at = padTime(v); }
      else if (slots && !slots.includes(v.toLowerCase())) return bad(`unknown slot ${w} (slots: ${ctx.slots!.join(', ') || 'none'})`);
      else out.at = v;
    } else if (w.startsWith('+') && w.length > 1) {
      const v = w.slice(1);
      if (v.toLowerCase() !== 'all' && members && !members.includes(v.toLowerCase())) return bad(`+${v} is not a member`);
      out.who.unshift(v.toLowerCase() === 'all' ? 'all' : v);
    } else if (words.at(-2) === 'done' && /^\d/.test(w)) {
      if (!STAMP.test(w)) return bad(`done needs a time (HH:MM) or a date (MM-DD): ${w}`);
      if (out.done || skipped !== null) return bad('two outcomes');
      out.done = TIME.test(w) ? padTime(w) : w;
      words.pop();
    } else if (parseEffort(w) !== null) { if (out.effort) return bad('two efforts'); out.effort = w; }
    else break;
    words.pop();
  }
  out.what = words.join(' ');
  if (!out.what) return bad('nothing to do');
  out.link = isPath(out.what);
  return out;
}

/** A plan line as a file writes it. */
export function formatPlanLine(l: PlanLine): string {
  return [
    l.what,
    l.at && '@' + l.at,
    ...l.who.map(w => '+' + (w === 'all' ? 'All' : w)),
    l.effort,
    l.key && '!',
    l.done !== null ? `done ${l.done}` : l.skipped !== null ? `skipped${l.skipped ? ' ' + l.skipped : ''}` : null,
    l.note && `-- ${l.note}`,
  ].filter(Boolean).join(' ');
}

/** A new line for a link or free text. */
export const planLine = (what: string, fields: Partial<Omit<PlanLine, 'what' | 'link'>> = {}): PlanLine =>
  ({ what, link: isPath(what), at: null, who: [], effort: null, key: false, done: null, skipped: null, note: null, ...fields });

// ---------- link targets ----------
const ROOTS = ['inbox', 'sources', 'archive', 'plan', 'projects', 'messages'];
/** A plan line's path -> the item's path in the repo ("music/piano" -> "projects/music/piano"). */
export const linkTarget = (what: string): string => (ROOTS.includes(what.slice(0, what.indexOf('/'))) ? what : `projects/${what}`);
/** An item's path -> how a plan line names it (without "projects/"). */
export const linkName = (path: string): string => (path.startsWith('projects/') ? path.slice(9) : path);
