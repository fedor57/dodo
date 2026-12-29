// Plan files: plan/<period>.yaml, one per week ("2026-12-W1": day lines and the week's goals), month
// ("2026-12") or year ("2026"): goals in todo / doing / done (docs/storage-format.md, Plan files). Kept
// forever: they are the history. A line dodo cannot read is kept as written; when dodo next writes
// the file, it moves the line into `comments` with the reason, so nothing is lost and a person or
// an agent can fix it.
import { parseYaml, dumpYaml, isPlainObject } from '../yaml.ts';
import { str, trimEnd, multiline, parseComments, commentsOut } from '../format.ts';
import { parsePlanLine, formatPlanLine, isBad, type LineContext } from '../../shared/lines.ts';
import { WEEKDAYS, periodKind, slotNames } from '../../shared/rhythm.ts';
import type { Yaml, YamlMap, PlanFile, PlanEntry, SpaceFile, TaskComment } from '../types.ts';

import { GOAL_COLUMNS } from '../../shared/types.ts';
const PLAN_KEYS = ['status', 'note', ...WEEKDAYS, ...GOAL_COLUMNS, 'review', 'comments'];

const LINE_KEYS: ReadonlySet<string> = new Set([...WEEKDAYS, ...GOAL_COLUMNS]);

export const planPath = (period: string): string => `plan/${period}.yaml`;

/** A list item as a line of text. "a skipped: b" reads in YAML as a one-key map: put it back. */
function itemText(v: Yaml): string | null {
  if (v === null) return null;
  if (typeof v !== 'object') return String(v);
  if (isPlainObject(v) && Object.keys(v).length === 1) {
    const [k, x] = Object.entries(v)[0]!;
    if (x === null || typeof x !== 'object') return `${k}: ${x ?? ''}`.trim();
  }
  return null;
}

function entries(v: Yaml | undefined, ctx: LineContext): PlanEntry[] {
  if (v == null) return [];
  const list = Array.isArray(v) ? v : [v];
  return list.flatMap(item => {
    const text = itemText(item);
    if (text === null) return item === null ? [] : [{ raw: JSON.stringify(item), bad: 'not a line of text' }];
    return [parsePlanLine(text, ctx)];
  });
}

/** What lines of a Space are checked against: its slot names and members' names. */
export const lineContext = (space: SpaceFile): LineContext =>
  ({ slots: slotNames(space.slots, space.slots_weekend), members: space.members.map(m => m.name).filter(Boolean) });

/** text: the file; period: "2026-12-W1" (from the file name); ctx: slots and members to check lines against. */
export function parsePlan(text: string, period: string, ctx: LineContext = {}): PlanFile {
  if (!periodKind(period)) throw new Error(`not a plan period: ${period} (weeks are named by their Sunday, like 2027-01-W1)`);
  const y = parseYaml(text);
  const extra: YamlMap = {};
  for (const [k, v] of Object.entries(y)) if (!PLAN_KEYS.includes(k)) extra[k] = v;
  const goalCtx = { members: ctx.members }; // goals have no slots
  const p: PlanFile = {
    path: planPath(period), period, extra,
    status: str(y.status), note: str(y.note) && trimEnd(y.note),
    days: {},
    todo: entries(y.todo, goalCtx), doing: entries(y.doing, goalCtx), done: entries(y.done, goalCtx),
    review: str(y.review) && trimEnd(y.review),
    comments: parseComments(y.comments),
  };
  for (const d of WEEKDAYS) if (y[d] != null) p.days[d] = entries(y[d], ctx);
  return p;
}

/** The file's text. Lines that could not be read go into `comments` (by "dodo" at `now`, a local stamp). */
export function serializePlan(p: PlanFile, now: string): string {
  const moved: TaskComment[] = [];
  const lines = (list: PlanEntry[] | undefined, where: string): string[] | null => {
    const out: string[] = [];
    for (const e of list || []) {
      if (isBad(e)) moved.push({ author: 'dodo', at: now, text: `could not read a line in ${where} (${e.bad}): ${e.raw}` });
      else out.push(formatPlanLine(e));
    }
    return out.length ? out : null;
  };
  const m: { [key: string]: Yaml } = { status: p.status, note: p.note && multiline(p.note) };
  for (const d of WEEKDAYS) m[d] = lines(p.days[d], d);
  for (const c of GOAL_COLUMNS) m[c] = lines(p[c], c);
  m.review = p.review && multiline(p.review);
  for (const k of Object.keys(p.extra)) if (!(k in m)) m[k] = p.extra[k]!;
  const comments = [...p.comments, ...moved];
  if (comments.length) m.comments = commentsOut(comments);
  return dumpYaml(m, 0, LINE_KEYS);
}

/** An empty plan file for a period. */
export const emptyPlan = (period: string): PlanFile => ({
  path: planPath(period), period, status: null, note: null, days: {}, todo: [], doing: [], done: [], review: null, comments: [], extra: {},
});
