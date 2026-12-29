// Plans (plan/<period>.yaml) of a Space: a week's day lines. The goals in the same files: goals.ts.
import { fail } from '../../errors.ts';
import { access } from '../../identity.ts';
import { applyPlanOps, readPlan, nowStamp } from '../../plans.ts';
import { actor, limit, short } from '../input.ts';
import { apiPlan } from '../shape.ts';
import type * as ApiT from '../../../shared/types.ts';
import type { Space, Tx } from '../../store.ts';
import type { Body, SpaceData } from '../../types.ts';
import type { Router } from '../router.ts';

/** The operations of a request to change a plan file (each is checked when it is applied). */
export const opsOf = (body: Body): ApiT.PlanOp[] => {
  const ops: ApiT.PlanOp[] = Array.isArray(body.ops) && body.ops.length ? body.ops : fail(400, 'ops must be a non-empty list');
  return ops.length > 100 ? fail(400, 'at most 100 operations at once') : ops;
};

/** Make a change on the files, read the result (`look`), and take everything back. */
export async function dryRun<T>(s: Space, message: string, fn: (tx: Tx, data: SpaceData) => Promise<unknown>, look: () => T | Promise<T>): Promise<T> {
  const DRY = Symbol('dry run');
  let out: { value: T } | null = null;
  try {
    await s.change(message, null, async (tx, data) => {
      await fn(tx, data);
      await s.load();
      out = { value: await look() };
      throw Object.assign(new Error('dry run'), { [DRY]: true });
    });
  } catch (e) { if (!(e as { [DRY]?: boolean })[DRY]) throw e; }
  return out!['value'];
}

export function planRoutes({ route }: Router): void {
  route('GET', '/api/plan/:space/:period', ({ user, params }) => {
    const s = access(user, params.space);
    return apiPlan(s, readPlan(s.data, params.period));
  });

  route('POST', '/api/plan/:space/:period', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const ops = opsOf(body);
    readPlan(s.data, params.period); // checks the period
    const message = limit(String(body.message || '').replace(/\s+/g, ' ').trim(), 200, 'message') || `Plan ${params.period}: ${ops.length === 1 ? `${ops[0]!.op} ${short(ops[0]!.what || ops[0]!.line || ops[0]!.goal || ops[0]!.list || '')}`.trim() : `${ops.length} changes`}`;
    if (body.dry_run) { // check everything on the files, change nothing
      const plan = await dryRun(s, message, (tx, data) => applyPlanOps(tx, data, params.period, ops, nowStamp(data)), () => apiPlan(s, readPlan(s.data, params.period)));
      return { ...plan, dry_run: true as const };
    }
    await s.change(message, actor(user, body), (tx, data) => applyPlanOps(tx, data, params.period, ops, nowStamp(data)));
    return apiPlan(s, readPlan(s.data, params.period));
  });
}
