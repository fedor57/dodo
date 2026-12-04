// Changes to plan files and announcements, inside one change (tx) like engine.ts. Done is stored
// once: completing a line that points to a one-off task completes the task; the line itself gets
// `done` only for routines, sources and free text (docs/items-and-plan.md §6.1).
import { fail } from './errors.ts';
import { localStamp } from './format.ts';
import { completeTask, reopenTask, taskAt } from './engine.ts';
import { serializePlan, emptyPlan, planPath, lineContext } from './kinds/plan.ts';
import { serializeAnnouncements, expiresAt, ANNOUNCEMENTS } from './kinds/announcements.ts';
import { parsePlanLine, isBad, linkName, linkTarget, planLine, type Announcement, type PlanLine } from '../shared/lines.ts';
import { WEEKDAYS, periodKind, rhythmOf, isRoutine } from '../shared/rhythm.ts';
import { GOAL_COLUMNS, PLAN_OPS, type PlanList, type PlanOp } from '../shared/types.ts';
import type { Tx } from './store.ts';
import type { PlanEntry, PlanFile, SpaceData, Task } from './types.ts';

const isList = (x: unknown): x is PlanList => WEEKDAYS.includes(x as never) || GOAL_COLUMNS.includes(x as never);
const isGoalList = (l: PlanList): boolean => GOAL_COLUMNS.includes(l as never);

function listOf(p: PlanFile, l: PlanList): PlanEntry[] {
  if (isGoalList(l)) return p[l as typeof GOAL_COLUMNS[number]];
  return (p.days[l as typeof WEEKDAYS[number]] ??= []);
}

/** The task a plan line points to (a one-off task or a routine), if it exists. */
export const lineTask = (data: SpaceData, l: PlanLine): Task | undefined => (l.link ? taskAt(data, linkTarget(l.what)) : undefined);
/** A one-off task: completing it is done once, in its file. */
const oneOff = (t: Task | undefined): t is Task => !!t && !isRoutine(rhythmOf(t));

/** "music/piano", "projects/music/piano" and "Buy a cake" name a line by its `what`. */
const sameWhat = (l: PlanEntry, what: string): boolean => !isBad(l) && (l.what === what || (l.link && l.what === linkName(what)));

export function readPlan(data: SpaceData, period: string): PlanFile {
  if (!periodKind(period)) fail(400, 'period must be YYYY-Www, YYYY-MM or YYYY');
  return structuredClone(data.plans.get(period)) || emptyPlan(period);
}

/** Apply ops to a plan file and write it. `now`: local "YYYY-MM-DD HH:MM". */
export async function applyPlanOps(tx: Tx, data: SpaceData, period: string, ops: PlanOp[], now: string): Promise<void> {
  const p = readPlan(data, period);
  const week = periodKind(period) === 'week';
  const ctx = lineContext(data.space);
  const parse = (text: unknown, goal: boolean): PlanLine => {
    const r = parsePlanLine(String(text ?? ''), goal ? { members: ctx.members } : ctx);
    return isBad(r) ? fail(400, `line "${r.raw}": ${r.bad}`) : r;
  };
  for (const [i, op] of ops.entries()) {
    try {
      if (!op || !PLAN_OPS.includes(op.op)) fail(400, `op must be one of ${PLAN_OPS.join(', ')}`);
      if (op.op === 'set') {
        for (const k of ['status', 'note', 'review'] as const) if (k in op) p[k] = op[k] ? String(op[k]).trim() || null : null;
        continue;
      }
      const name = op.list ?? fail(400, 'list is required (mon..sun, todo, doing, done)');
      if (!isList(name)) fail(400, 'list must be mon..sun, todo, doing or done');
      if (!week && !isGoalList(name)) fail(400, 'day lines are only in week files');
      const goal = isGoalList(name);
      const list = listOf(p, name);
      const find = (): number => {
        const k = typeof op.index === 'number' ? op.index : op.what != null ? list.findIndex(l => sameWhat(l, String(op.what))) : -1;
        return k >= 0 && k < list.length ? k : -1;
      };
      const found = (): number => { const k = find(); return k >= 0 ? k : fail(404, `no such line in ${name}${op.what ? `: ${op.what}` : ''}`); };
      const existing = (k: number): PlanLine => { const l = list[k]!; return isBad(l) ? fail(400, `line ${k} in ${name} could not be read: fix it with replace`) : l; };
      switch (op.op) {
        case 'add': {
          const l = parse(op.line, goal);
          const at = typeof op.index === 'number' ? Math.max(0, Math.min(op.index, list.length)) : list.length;
          list.splice(at, 0, l);
          break;
        }
        case 'replace': list[found()] = parse(op.line, goal); break;
        case 'remove': list.splice(found(), 1); break;
        case 'move': {
          const to = op.to && isList(op.to) ? op.to : fail(400, 'to must be mon..sun, todo, doing or done');
          if (!week && !isGoalList(to)) fail(400, 'day lines are only in week files');
          const [l] = list.splice(found(), 1);
          listOf(p, to).push(l!);
          break;
        }
        case 'done': case 'skip': {
          let k = find();
          if (k < 0) { // done or skipped without a line: the item landed by itself (due, at), or a new one
            if (!op.what) fail(404, 'no such line: give index or what');
            list.push(parse(op.what, goal));
            k = list.length - 1;
          }
          const l = existing(k);
          const t = lineTask(data, l);
          if (op.op === 'skip') { l.done = null; l.skipped = String(op.reason ?? '').trim(); break; }
          l.skipped = null;
          if (oneOff(t)) { if (!t.done) await completeTask(tx, data, t.path); } // done once, in the task
          else l.done = goal ? now.slice(5, 10) : op.at && /^\d{1,2}:\d{2}$/.test(op.at) ? op.at.padStart(5, '0') : now.slice(11, 16);
          if (goal && name !== 'done') { list.splice(k, 1); p.done.push(l); }
          break;
        }
        case 'undo': {
          const k = found();
          const l = existing(k);
          const t = lineTask(data, l);
          l.done = null;
          l.skipped = null;
          if (oneOff(t) && t.done) await reopenTask(tx, data, t.path);
          if (goal && name === 'done') { list.splice(k, 1); p.doing.push(l); }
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

// ---------- announcements ----------
/** The announcements still current at `now` (local "YYYY-MM-DD HH:MM"), with their places in the file. */
export function currentAnnouncements(data: SpaceData, now: string): { a: Announcement; index: number; expires: string | null }[] {
  return data.announcements.announcements.map((a, index) => ({ a, index, expires: expiresAt(a, now.slice(0, 10)) }))
    .filter(x => !x.expires || x.expires >= now);
}

/** Add one (expired ones are dropped from the file at the same time). */
export async function announce(tx: Tx, data: SpaceData, a: Announcement, now: string): Promise<void> {
  const keep = currentAnnouncements(data, now).map(x => x.a);
  await tx.write(ANNOUNCEMENTS, serializeAnnouncements({ ...data.announcements, announcements: [...keep, a] }));
}

/** Remove one by its place (and text, when given, to be sure); expired ones go too. */
export async function unannounce(tx: Tx, data: SpaceData, index: number, text: string | null, now: string): Promise<void> {
  const list = data.announcements.announcements;
  const a = list[index] ?? fail(404, 'No such announcement');
  if (text !== null && a.text !== text) fail(409, 'The announcements changed: reload and try again');
  const current = new Set(currentAnnouncements(data, now).map(x => x.index));
  await tx.write(ANNOUNCEMENTS, serializeAnnouncements({ ...data.announcements, announcements: list.filter((_, i) => i !== index && current.has(i)) }));
}

export const nowStamp = (data: SpaceData): string => localStamp(data.space.timezone);
