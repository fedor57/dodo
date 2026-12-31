// Goals of a Space (server/goals.ts). Asked for when the Goals page or a goal is opened, never part of
// the state the app loads: their marks may be read from the archive.
import * as goals from '../../goals.ts';
import { fail } from '../../errors.ts';
import { access } from '../../identity.ts';
import { applyPlanOps, nowStamp } from '../../plans.ts';
import { periodKind } from '../../../shared/rhythm.ts';
import { GOAL_OPS, MARK_KINDS, type GoalPeriod, type MarkKind, type PlanOp } from '../../../shared/types.ts';
import { actor, limit, oneLine, requiredText, short } from '../input.ts';
import { dryRun, opsOf } from './plans.ts';
import type { Body } from '../../types.ts';
import type { Router } from '../router.ts';

const listOf = (v: unknown, field: string): string[] =>
  (v == null ? [] : (Array.isArray(v) ? v : [v]).map(x => (typeof x === 'string' && x.trim() ? limit(x.trim(), 500, field) : fail(400, `${field} must be a list of names`))));

function goalFields(body: Body): goals.GoalPatch {
  const f: goals.GoalPatch = {};
  if ('title' in body) f.title = oneLine(body.title ?? '', 'title', 500);
  if ('for' in body) f.for = listOf(body.for, 'for');
  if ('links' in body) f.links = listOf(body.links, 'links');
  if ('vision' in body) f.vision = limit(String(body.vision ?? ''), 100000, 'vision').trim() || null;
  return f;
}
const kindOf = (v: unknown): MarkKind | undefined => (v == null ? undefined : MARK_KINDS.find(k => k === v) ?? fail(400, `kind must be one of ${MARK_KINDS.join(', ')}`));
const markFields = (body: Body) => ({
  kind: kindOf(body.kind), text: body.text == null ? undefined : requiredText(body.text, 'text', 20000), at: body.at == null ? body.at : String(body.at),
});

export function goalRoutes({ route }: Router): void {
  route('GET', '/api/goals/:space', ({ user, params, query }) => {
    const s = access(user, params.space);
    return goals.goalsPage(s, query.period || query.scale ? goals.askedPeriod(s.data, query.period, query.scale) : goals.openingPeriod(s.data, query.tab));
  });

  route('POST', '/api/goals/:space', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const f = goalFields(body), title = f.title ?? fail(400, 'title is required');
    const period = goals.askedPeriod(s.data, body.period, body.scale);
    const path = await s.change(`Add goal: ${short(title)}`, actor(user, body), (tx, data) => goals.createGoal(tx, data, { ...f, title }, period, nowStamp(data)));
    return goals.goalOut(s, path, user.name, period);
  });

  route('POST', '/api/goals/:space/focus', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const period = goals.askedPeriod(s.data, body.period, body.scale);
    const ops: PlanOp[] = opsOf(body);
    for (const op of ops) if (!GOAL_OPS.some(x => x === op?.op)) fail(400, `op must be one of ${GOAL_OPS.join(', ')}`);
    const message = limit(String(body.message || '').replace(/\s+/g, ' ').trim(), 200, 'message') || `Goals of ${period}: ${ops.length === 1 ? ops[0]!.op.replace('_', ' ') : `${ops.length} changes`}`;
    const title = (op: PlanOp) => (op.goal ? s.data.goals.get(goals.findGoal(s.data, op.goal).path)?.title : undefined);
    const text = ops.length === 1 && !body.message && title(ops[0]!) ? `${message} ${short(title(ops[0]!))}` : message;
    if (body.dry_run) {
      const out = await dryRun<GoalPeriod>(s, text, (tx, data) => applyPlanOps(tx, data, period, ops, nowStamp(data)), () => goals.periodOut(s, period));
      return { ...out, dry_run: true as const };
    }
    await s.change(text, actor(user, body), (tx, data) => applyPlanOps(tx, data, period, ops, nowStamp(data)));
    return goals.periodOut(s, period);
  });

  route('GET', '/api/goals/:space/:id', ({ user, params, query }) => {
    const s = access(user, params.space);
    return goals.goalOut(s, params.id!, user.name, query.period && periodKind(query.period) ? query.period : undefined);
  });

  route('PATCH', '/api/goals/:space/:id', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const old = goals.findGoal(s.data, params.id!);
    const path = await s.change(`Edit goal: ${short(old.title)}`, actor(user, body), (tx, data) => goals.updateGoal(tx, data, old.path, goalFields(body), nowStamp(data)));
    return { ...await goals.goalOut(s, path, user.name), ...(path !== old.path ? { renamed: { from: `${s.id}/${old.path}`, to: `${s.id}/${path}` } } : {}) };
  });

  route('DELETE', '/api/goals/:space/:id', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const g = goals.findGoal(s.data, params.id!);
    return { deleted: await s.change(`Delete goal: ${short(g.title)}`, actor(user, body), (tx, data) => goals.deleteGoal(tx, data, g.path, nowStamp(data))) };
  });

  route('POST', '/api/goals/:space/:id/marks', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const g = goals.findGoal(s.data, params.id!), f = markFields(body), raise = body.raise == null ? undefined : String(body.raise);
    const kind = f.kind ?? (raise || f.at === null ? 'result' : 'progress');
    const path = await s.change(`Goal ${kind}: ${short(g.title)}`, actor(user, body), (tx, data) => goals.addMark(tx, data, g.path, { ...f, kind, raise, author: user.name }, nowStamp(data)));
    return goals.goalOut(s, path, user.name);
  });

  const record = (body: Body): string => requiredText(body.record, 'record', 1000);
  route('PATCH', '/api/goals/:space/:id/marks', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const g = goals.findGoal(s.data, params.id!);
    const path = await s.change(`Edit a record of goal: ${short(g.title)}`, actor(user, body), (tx, data) => goals.editMark(tx, data, g.path, record(body), markFields(body), user.name, nowStamp(data)));
    return goals.goalOut(s, path, user.name);
  });

  route('DELETE', '/api/goals/:space/:id/marks', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const g = goals.findGoal(s.data, params.id!);
    const path = await s.change(`Delete a record of goal: ${short(g.title)}`, actor(user, body), (tx, data) => goals.removeMark(tx, data, g.path, record(body), user.name));
    return goals.goalOut(s, path, user.name);
  });
}
