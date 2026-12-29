// Changes to plan files, inside one change (tx) like engine.ts. Done is stored
// once: completing a line that points to a one-off task completes the task; the line itself gets
// `done` only for routines, sources and free text (docs/storage-format.md, Plan files).
import { fail } from './errors.ts';
import { localStamp, normStamp } from './format.ts';
import { completeTask, reopenTask, taskAt } from './engine.ts';
import { serializePlan, emptyPlan, planPath, lineContext } from './kinds/plan.ts';
import { parsePlanLine, isBad, linkName, linkTarget, planLine, type PlanLine } from '../shared/lines.ts';
import { applyGoalOp } from './goals.ts';
import { WEEKDAYS, periodKind, rhythmOf, isRoutine } from '../shared/rhythm.ts';
import { DAY_OPS, GOAL_OPS, type PlanList, type PlanOp } from '../shared/types.ts';
import type { Tx } from './store.ts';
import type { PlanEntry, PlanFile, SpaceData, Task } from './types.ts';

/** The forms of a period id, for error messages. */
export const PERIOD_HELP = 'a week "2027-01-W1" (by its Sunday: the month and which Sunday of it), a month "2027-01", a season "2027-winter", a year "2027" or "life"';

const isList = (x: unknown): x is PlanList => WEEKDAYS.includes(x as never);

/** The task a plan line points to (a one-off task or a routine), if it exists. */
export const lineTask = (data: SpaceData, l: PlanLine): Task | undefined => (l.link ? taskAt(data, linkTarget(l.what)) : undefined);
/** A one-off task: completing it is done once, in its file. */
const oneOff = (t: Task | undefined): t is Task => !!t && !isRoutine(rhythmOf(t));

/** "music/piano", "projects/music/piano" and "Buy a cake" name a line by its `what`. */
const sameWhat = (l: PlanEntry, what: string): boolean => !isBad(l) && (l.what === what || (l.link && l.what === linkName(what)));

export function readPlan(data: SpaceData, period: string): PlanFile {
  if (!periodKind(period)) fail(400, `${period} is not a period: ${PERIOD_HELP}`);
  return structuredClone(data.plans.get(period)) || emptyPlan(period);
}

/** Apply ops to a plan file and write it. `now`: local "YYYY-MM-DD HH:MM". */
export async function applyPlanOps(tx: Tx, data: SpaceData, period: string, ops: PlanOp[], now: string): Promise<void> {
  const p = readPlan(data, period);
  const ctx = lineContext(data.space);
  const parse = (text: unknown): PlanLine => {
    const r = parsePlanLine(String(text ?? ''), ctx);
    return isBad(r) ? fail(400, `line "${r.raw}": ${r.bad}`) : r;
  };
  for (const [i, op] of ops.entries()) {
    try {
      if (!op || ![...DAY_OPS, ...GOAL_OPS].includes(op.op)) fail(400, `op must be one of ${[...new Set([...DAY_OPS, ...GOAL_OPS])].join(', ')}`);
      if (op.op === 'set') {
        for (const k of ['status', 'note', 'review'] as const) if (k in op) p[k] = op[k] ? String(op[k]).trim() || null : null;
        if ('planned' in op) {
          const date = op.planned === true ? now.slice(0, 10) : op.planned;
          p.planned = !date ? null : normStamp(date)?.slice(0, 10) ?? fail(400, 'planned must be a date, YYYY-MM-DD, or true for today');
        }
        continue;
      }
      if (op.op === 'focus' || op.op === 'unfocus' || op.op === 'keep_all') { await applyGoalOp(tx, data, p, op, now); continue; }
      const name = op.list ?? fail(400, 'list is required (mon..sun)');
      if (!isList(name)) fail(400, 'list must be mon..sun');
      if (periodKind(period) !== 'week') fail(400, 'day lines are only in week files');
      const list: PlanEntry[] = p.days[name] ??= [];
      const find = (): number => {
        const k = typeof op.index === 'number' ? op.index : op.what != null ? list.findIndex(l => sameWhat(l, String(op.what))) : -1;
        return k >= 0 && k < list.length ? k : -1;
      };
      const found = (): number => { const k = find(); return k >= 0 ? k : fail(404, `no such line in ${name}${op.what ? `: ${op.what}` : ''}`); };
      const existing = (k: number): PlanLine => { const l = list[k]!; return isBad(l) ? fail(400, `line ${k} in ${name} could not be read: fix it with replace`) : l; };
      switch (op.op) {
        case 'add': {
          const l = parse(op.line);
          const at = typeof op.index === 'number' ? Math.max(0, Math.min(op.index, list.length)) : list.length;
          list.splice(at, 0, l);
          break;
        }
        case 'replace': list[found()] = parse(op.line); break;
        case 'remove': list.splice(found(), 1); break;
        case 'move': {
          const to = op.to && isList(op.to) ? op.to : fail(400, 'to must be mon..sun');
          const [l] = list.splice(found(), 1);
          (p.days[to] ??= []).push(l!);
          break;
        }
        case 'done': case 'skip': {
          let k = find();
          if (k < 0) { // done or skipped without a line: the item landed by itself (due, at), or a new one
            if (!op.what) fail(404, 'no such line: give index or what');
            list.push(parse(op.what));
            k = list.length - 1;
          }
          const l = existing(k);
          const t = lineTask(data, l);
          if (op.op === 'skip') { l.done = null; l.skipped = String(op.reason ?? '').trim(); break; }
          l.skipped = null;
          if (oneOff(t)) { if (!t.done) await completeTask(tx, data, t.path); } // done once, in the task
          else l.done = op.at && /^\d{1,2}:\d{2}$/.test(op.at) ? op.at.padStart(5, '0') : now.slice(11, 16);
          break;
        }
        case 'undo': {
          const k = found();
          const l = existing(k);
          const t = lineTask(data, l);
          l.done = null;
          l.skipped = null;
          if (oneOff(t) && t.done) await reopenTask(tx, data, t.path);
          break;
        }
      }
    } catch (e) {
      (e as Error).message = `operation ${i + 1} (${op?.op}): ${(e as Error).message}`;
      throw e;
    }
  }
  await tx.write(planPath(period), serializePlan(p, now));
}

/** The plan line text of an item path or free text (as a person would write it). */
export const lineFor = (what: string, fields: Partial<PlanLine> = {}): PlanLine => planLine(what.startsWith('projects/') ? linkName(what) : what, fields);

export const nowStamp = (data: SpaceData): string => localStamp(data.space.timezone);
