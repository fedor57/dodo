// Tasks and routines: one .yaml file each under inbox/ or projects/ (docs/storage-format.md,
// Task file and Routines). A routine is a task with a pressure that repeats (`at` with a
// recurrence, `cadence`, `aim`); it is never done itself, only its occurrences in plan files.
import { parseYaml, dumpYaml, isPlainObject } from '../yaml.ts';
import { basename, str, names, oneOrList, bad, trimEnd, multiline, normStamp, parseComments, commentsOut } from '../format.ts';
import { parseSize } from '../../shared/model.ts';
import type { Priority } from '../../shared/types.ts';
import type { Yaml, YamlMap, TaskFile, People, Tick } from '../types.ts';

/** The keys of a task file, in file order. */
export const TASK_KEYS = [
  'title', 'name', 'who', 'at', 'due', 'repeat', 'cadence', 'aim', 'days', 'slot', 'effort', 'rotate', 'until',
  'priority', 'size', 'section', 'deadline', 'remind', 'remind_at', 'source', 'done', 'created', 'updated', 'notes', 'comments', 'google', 'ticks',
];

/** `remind_at`: "HH:MM" or "YYYY-MM-DD HH:MM". */
export const REMIND_AT_RE = /^(\d{4}-\d{2}-\d{2} )?\d{2}:\d{2}$/;

/** `google:` -> member name -> Google task id (anything else is dropped: the sync writes it). */
function parseGoogle(v: Yaml | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, id] of Object.entries(v)) if (typeof id === 'string' && id) out[k] = id;
  return out;
}

/** `ticks:` -> the completed occurrences, oldest first. */
function parseTicks(v: Yaml | undefined, tz: string): Tick[] {
  if (v == null) return [];
  if (!isPlainObject(v)) return bad('ticks: not a list of "<occurrence>: <when it was done>"');
  const stamp = (x: Yaml): string => normStamp(x, tz) ?? bad(`ticks: not a date: ${x}`);
  return sortTicks(Object.entries(v).map(([due, at]) => ({ due: stamp(due).replace(' ', 'T'), at: stamp(at) })));
}
/** Oldest first, each occurrence once: of two the last given one stays. */
export const sortTicks = (list: Tick[]): Tick[] =>
  [...new Map(list.map(t => [t.due, t])).values()].sort((a, b) => a.due.localeCompare(b.due));
export const ticksOut = (list: Tick[]): YamlMap => Object.fromEntries(list.map(t => [t.due.replace('T', ' '), t.at]));

// Priority in a file: p1 / p2 / p3 (1 / 2 / 3 are read too). In memory 1..4 (4 = none).
export function parsePriority(v: unknown): Priority {
  const m = /^p?([1-4])$/i.exec(String(v ?? '').trim());
  return m ? (+m[1]! as Priority) : 4;
}

/** `who:` -> 'all', the names, or null (not decided yet). */
export function parsePeople(v: Yaml | undefined): People | null {
  const list = names(v);
  if (list.some(n => n.toLowerCase() === 'all')) return 'all';
  return list.length ? list : null;
}
export const peopleOut = (p: People | null): Yaml => (p === 'all' ? 'All' : oneOrList(p ?? []));

/** A `remind_at` as written ("9:30" reads as "09:30"). */
function remindAt(v: Yaml | undefined): string | null {
  if (v == null || v === '') return null;
  const s = String(v).trim().replace('T', ' ').replace(/(^|\s)(\d):/, (_, a: string, h: string) => `${a}0${h}:`);
  return REMIND_AT_RE.test(s) ? s : bad(`remind_at: not a time: ${v}`);
}

// text: a task .yaml file; path: repo-relative without ".yaml"; tz: the Space timezone.
// In memory: due "YYYY-MM-DD[THH:MM]"; done / createdFile / updatedFile as local stamps (done
// may be `true`: completed, time unknown); priority 1..4; description = notes. The pressure
// fields (at, cadence, aim, days, effort, ...) keep the text as written: a value that does not
// parse stays in the file and is ignored by the logic (shared/rhythm.ts rhythmOf), for a person
// or an agent to fix.
export function parseTask(text: string, path: string, tz = 'UTC'): TaskFile {
  const y = parseYaml(text);
  const extra: YamlMap = {};
  for (const [k, v] of Object.entries(y)) if (!TASK_KEYS.includes(k)) extra[k] = v;
  const date = (k: string, v: Yaml): string => normStamp(v, tz) || bad(`${k}: not a date: ${v}`);
  const raw = (k: string): string | null => str(y[k])?.trim() || null;
  return {
    path,
    extra,
    title: str(y.title)?.trim() || basename(path).replace(/-/g, ' '),
    name: raw('name'),
    who: parsePeople(y.who),
    at: raw('at'),
    due: y.due != null ? date('due', y.due).replace(' ', 'T') : null,
    repeat: str(y.repeat),
    cadence: raw('cadence'),
    aim: raw('aim'),
    days: names(y.days),
    slot: raw('slot'),
    effort: raw('effort'),
    rotate: raw('rotate'),
    until: y.until != null ? date('until', y.until).slice(0, 10) : null,
    priority: parsePriority(y.priority),
    size: parseSize(y.size) ?? raw('size'),
    section: str(y.section),
    deadline: y.deadline != null ? date('deadline', y.deadline).slice(0, 10) : null,
    remind: names(y.remind).filter(n => n.toLowerCase() !== 'all'),
    remindAt: remindAt(y.remind_at),
    source: str(y.source),
    google: parseGoogle(y.google),
    done: y.done === true ? true : y.done != null && y.done !== false ? date('done', y.done) : null,
    createdFile: y.created != null ? date('created', y.created) : null,
    updatedFile: y.updated != null ? date('updated', y.updated) : null,
    description: trimEnd(str(y.notes)),
    comments: parseComments(y.comments),
    ticks: parseTicks(y.ticks, tz),
  };
}

/** The keys of a task file, in file order (null = not written). */
export function taskMeta(t: TaskFile): { [key: string]: Yaml } {
  const m: { [key: string]: Yaml } = {
    title: t.title,
    name: t.name || null,
    who: peopleOut(t.who),
    at: t.at || null,
    due: t.due ? t.due.replace('T', ' ') : null,
    repeat: t.repeat || null,
    cadence: t.cadence || null,
    aim: t.aim || null,
    days: oneOrList(t.days),
    slot: t.slot || null,
    effort: t.effort || null,
    rotate: t.rotate || null,
    until: t.until || null,
    priority: t.priority >= 1 && t.priority <= 3 ? `p${t.priority}` : null,
    size: t.size || null,
    section: t.section || null,
    deadline: t.deadline || null,
    remind: oneOrList(t.remind),
    remind_at: t.remindAt || null,
    source: t.source || null,
    done: t.done || null,
    created: t.createdFile || null,
    updated: t.updatedFile || null,
  };
  for (const k of Object.keys(t.extra || {})) if (!(k in m)) m[k] = t.extra[k]!;
  if (t.description) m.notes = multiline(t.description);
  if (t.comments?.length) m.comments = commentsOut(t.comments);
  if (t.google && Object.keys(t.google).length) m.google = { ...t.google };
  if (t.ticks?.length) m.ticks = ticksOut(t.ticks);
  return m;
}

export const serializeTask = (t: TaskFile): string => dumpYaml(taskMeta(t));
