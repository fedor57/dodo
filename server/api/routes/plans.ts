// Plans (plan/<period>.yaml) and announcements (announcements.yaml) of a Space.
import { fail } from '../../errors.ts';
import { access } from '../../identity.ts';
import { applyPlanOps, readPlan, announce, unannounce, nowStamp } from '../../plans.ts';
import { actor, limit, oneLine, short } from '../input.ts';
import { apiPlan, announcementsOut } from '../shape.ts';
import { isMemberNamed } from '../../../shared/model.ts';
import type * as ApiT from '../../../shared/types.ts';
import type { App } from '../../types.ts';
import type { Router } from '../router.ts';

const STAMP_RE = /^\d{4}-\d{2}-\d{2}( \d{1,2}:\d{2})?$/;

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

  route('GET', '/api/announcements/:space', ({ user, params }) => announcementsOut(access(user, params.space)));

  route('POST', '/api/announcements/:space', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const text = oneLine(body.text, 'text', 200);
    const list: unknown[] = Array.isArray(body.who) ? body.who : body.who ? [body.who] : [];
    const who = list.map(w => s.data.space.members.find(m => isMemberNamed(m, String(w)))?.name || fail(400, `${w} is not a member`));
    const until = body.until == null || body.until === '' ? null : STAMP_RE.test(String(body.until)) ? String(body.until) : fail(400, 'until must be YYYY-MM-DD or YYYY-MM-DD HH:MM');
    const now = nowStamp(s.data);
    await s.change(`Announce: ${short(text)}`, actor(user, body), (tx, data) =>
      announce(tx, data, { text, who, until: until && until.slice(0, 4) === now.slice(0, 4) ? until.slice(5) : until, author: user.name, at: now.slice(5) }, now));
    return announcementsOut(s);
  });

  route('DELETE', '/api/announcements/:space/:index', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const index = /^\d+$/.test(params.index) ? Number(params.index) : fail(400, 'index must be a number');
    const a = s.data.announcements.announcements[index] ?? fail(404, 'No such announcement');
    await s.change(`Remove announcement: ${short(a.text)}`, actor(user, body), (tx, data) =>
      unannounce(tx, data, index, typeof body.text === 'string' ? body.text : null, nowStamp(data)));
    return announcementsOut(s);
  });
}
