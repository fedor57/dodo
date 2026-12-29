// Several task changes as one commit (for one request, or a cleanup): all of them or none.
// ops: [{op: create|update|complete|reopen|delete|comment, id?, as?, text?, occurrence?, fields?}]. A created task
// can be named with `as` and referred to later as "$name" (in id or fields.parentId).
// dry_run: check everything, change nothing.
import * as engine from '../../engine.ts';
import { fail } from '../../errors.ts';
import { findTask } from '../../engine.ts';
import { access } from '../../identity.ts';
import { actor, commentText, dueOf, limit, requestNo, taskFields } from '../input.ts';
import { taskOut } from '../shape.ts';
import { addTask } from './tasks.ts';
import { BATCH_OPS } from '../../../shared/types.ts';
import type * as ApiT from '../../../shared/types.ts';
import type { Body } from '../../types.ts';
import type { Router } from '../router.ts';

/** A batch operation as sent: unchecked until the loop below looks at it. */
type RawOp = { op?: unknown; id?: unknown; as?: unknown; text?: unknown; occurrence?: unknown; fields?: Body } | null | undefined;
type OpResult = ApiT.BatchStep;

export function batchRoutes({ route }: Router): void {
  route('POST', '/api/batch', async ({ user, body }) => {
    const s = access(user, body.space, true);
    const ops: RawOp[] = Array.isArray(body.ops) && body.ops.length ? body.ops : fail(400, 'ops must be a non-empty list');
    if (ops.length > 100) fail(400, 'at most 100 operations at once');
    const n = requestNo(body);
    const message = limit(String(body.message || '').replace(/\s+/g, ' ').trim(), 200, 'message') || `${ops.length} task changes`;
    const DRY = Symbol('dry run');
    let results: OpResult[];
    try {
      results = await s.change(message, actor(user, body), async tx => {
        const names: Record<string, string> = {}, out: OpResult[] = [];
        const ref = (id: unknown): string => (typeof id === 'string' && id.startsWith('$') ? names[id.slice(1)] || fail(400, `unknown reference ${id}`) : String(id));
        for (const [i, op] of ops.entries()) {
          try {
            if (!op || !BATCH_OPS.includes(op.op as ApiT.BatchOpName)) return fail(400, `op must be one of ${BATCH_OPS.join(', ')}`);
            const data = s.data; // reloaded after every operation, so later ones see earlier ones
            const fields: Body = { ...(op.fields || {}) };
            if (typeof fields.parentId === 'string') fields.parentId = ref(fields.parentId);
            const id = op.op === 'create' ? '' : ref(op.id || fail(400, 'id is required'));
            let r: OpResult;
            if (op.op === 'create') {
              r = { op: 'create', id: await addTask(tx, data, s, fields, n) };
              if (op.as) names[String(op.as)] = r.id;
            } else if (op.op === 'update') {
              r = { op: 'update', from: id, id: await engine.updateTask(tx, data, findTask(data, id).path, taskFields(fields, data, s)) };
            } else if (op.op === 'complete') {
              r = { op: 'complete', id: (await engine.completeTask(tx, data, findTask(data, id).path)).path };
            } else if (op.op === 'reopen') {
              r = { op: 'reopen', id: await engine.reopenTask(tx, data, id, dueOf(op.occurrence, 'occurrence')) };
            } else if (op.op === 'delete') {
              r = { op: 'delete', id, deleted: await engine.deleteTask(tx, data, findTask(data, id).path) };
            } else {
              const text = commentText(op.text);
              r = { op: 'comment', id: await engine.addComment(tx, data, findTask(data, id).path, user.name, text) };
            }
            out.push(r);
            await s.load();
          } catch (e) {
            (e as Error).message = `operation ${i + 1} (${op?.op}): ${(e as Error).message}`;
            throw e;
          }
        }
        if (body.dry_run) throw Object.assign(new Error('dry run'), { [DRY]: out });
        return out;
      });
    } catch (e) {
      const dry = (e as { [DRY]?: OpResult[] })[DRY];
      if (dry) return { dry_run: true, ok: true, results: dry };
      throw e;
    }
    return { ok: true, results: results.map(r => (r.op === 'delete' ? r : { ...r, task: taskOut(s, r.id) })) };
  });
}
