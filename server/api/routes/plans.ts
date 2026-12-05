// Plans (plan/<period>.yaml) of a Space.
import { fail } from '../../errors.ts';
import { access } from '../../identity.ts';
import { applyPlanOps, readPlan, nowStamp } from '../../plans.ts';
import { actor, limit, short } from '../input.ts';
import { apiPlan } from '../shape.ts';
import type * as ApiT from '../../../shared/types.ts';
import type { App } from '../../types.ts';
import type { Router } from '../router.ts';

export function planRoutes({ route }: Router, _app: App): void {
  route('GET', '/api/plan/:space/:period', ({ user, params }) => {
    const s = access(user, params.space);
    return apiPlan(s, readPlan(s.data, params.period));
  });

  route('POST', '/api/plan/:space/:period', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const ops: ApiT.PlanOp[] = Array.isArray(body.ops) && body.ops.length ? body.ops : fail(400, 'ops must be a non-empty list');
    if (ops.length > 100) fail(400, 'at most 100 operations at once');
    readPlan(s.data, params.period); // checks the period
    const message = limit(String(body.message || '').replace(/\s+/g, ' ').trim(), 200, 'message') || `Plan ${params.period}: ${ops.length === 1 ? `${ops[0]!.op} ${short(ops[0]!.what || ops[0]!.line || ops[0]!.list || '')}`.trim() : `${ops.length} changes`}`;
    if (body.dry_run) { // check everything on a copy, change nothing
      const DRY = Symbol('dry run');
      let plan: ApiT.Plan | null = null;
      try {
        await s.change(message, null, async (tx, data) => {
          await applyPlanOps(tx, data, params.period, ops, nowStamp(data));
          await s.load();
          plan = apiPlan(s, readPlan(s.data, params.period));
          throw Object.assign(new Error('dry run'), { [DRY]: true });
        });
      } catch (e) { if (!(e as { [DRY]?: boolean })[DRY]) throw e; }
      return { ...plan!, dry_run: true as const };
    }
    await s.change(message, actor(user, body), (tx, data) => applyPlanOps(tx, data, params.period, ops, nowStamp(data)));
    return apiPlan(s, readPlan(s.data, params.period));
  });
}
