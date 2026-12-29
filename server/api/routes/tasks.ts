// Tasks: list, create, read, edit, delete, complete, reopen, comment, move to another Space.
import * as engine from '../../engine.ts';
import { fail } from '../../errors.ts';
import { findTask, projectAt, taskAt } from '../../engine.ts';
import { archivedPath, archivedTask } from '../../archive.ts';
import { linkTask } from '../../goals.ts';
import { issueUrl } from '../../requests.ts';
import { access, inScope } from '../../identity.ts';
import { actor, commentText, DUE_RE, requestNo, short, taskFields } from '../input.ts';
import { apiTask, taskOut } from '../shape.ts';
import type * as ApiT from '../../../shared/types.ts';
import type { Space, Tx } from '../../store.ts';
import type { Body, User } from '../../types.ts';
import type { Router } from '../router.ts';

/** Create a task inside a change: fields checked, a title required. A task made for a request
 * (`n`, the issue number) gets the issue as its source unless the client gave one. */
export async function addTask(tx: Tx, data: Space['data'], s: Space, fields: Body, n: number | null): Promise<string> {
  const f = taskFields(n && s.repo && !fields.source ? { ...fields, source: issueUrl(s.repo, n) } : fields, data, s);
  if (!f.title) return fail(400, 'title is required');
  return engine.createTask(tx, data, { ...f, title: f.title });
}

/** Create a task as its own commit ("Add task: ..."). */
export async function createTask(user: User, s: Space, body: Body): Promise<ApiT.TaskResult> {
  const n = requestNo(body);
  const path = await s.change(`Add task: ${short(body.title)}`, actor(user, body), async (tx, data) => {
    const task = await addTask(tx, data, s, body, n);
    if (body.goal) await linkTask(tx, data, String(body.goal), task);
    return task;
  });
  return taskOut(s, path);
}

export function taskRoutes({ route }: Router): void {
  route('GET', '/api/tasks', ({ user, query }) => inScope(user, query.space)
    .flatMap(({ s }) => s.data.tasks.filter(t => !t.done && (!query.projectId || t.project === query.projectId)).map(t => apiTask(s, t))));

  route('POST', '/api/tasks', ({ user, body }) => {
    const s = access(user, body.space || user.visible.find(v => v.role !== 'viewer')?.s.id, true);
    const { space, ...rest } = body;
    return createTask(user, s, rest);
  });

  route('GET', '/api/tasks/:space/:id', async ({ user, params }) => {
    const s = access(user, params.space);
    if (archivedPath(params.id)) {
      const a = await archivedTask(s, params.id) ?? fail(404, 'No such task');
      return { ...apiTask(s, a.task), archived: true as const, subtasks: a.subtasks.map(t => ({ ...apiTask(s, t), archived: true as const })) };
    }
    return apiTask(s, findTask(s.data, params.id));
  });

  route('GET', '/api/tasks/:space/:id/history', async ({ user, params }) => {
    const s = access(user, params.space);
    if (archivedPath(params.id) && await archivedTask(s, params.id)) return s.historyOf(params.id);
    return s.historyOf(findTask(s.data, params.id).path);
  });

  route('PATCH', '/api/tasks/:space/:id', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const t = findTask(s.data, params.id);
    const msg = 'title' in body && body.title !== t.title ? `Rename: ${short(t.title)} → ${short(body.title)}` : `Edit task: ${short(t.title)}`;
    const path = await s.change(msg, actor(user, body), (tx, data) => engine.updateTask(tx, data, params.id, taskFields(body, data, s)));
    return taskOut(s, path, params.id);
  });

  route('DELETE', '/api/tasks/:space/:id', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const deleted = await s.change(`Delete task: ${short(findTask(s.data, params.id).title)}`, actor(user, body), (tx, data) => engine.deleteTask(tx, data, params.id));
    return { deleted };
  });

  route('POST', '/api/tasks/:space/:id/complete', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const r = await s.change(`Complete task: ${short(findTask(s.data, params.id).title)}`, actor(user, body), (tx, data) => engine.completeTask(tx, data, params.id, typeof body.due === 'string' && DUE_RE.test(body.due) ? body.due : null));
    return { ...taskOut(s, r.path), ...(r.previousDate ? { previousDate: r.previousDate } : {}) };
  });

  route('POST', '/api/tasks/:space/:id/reopen', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const title = ((await archivedTask(s, params.id))?.task ?? findTask(s.data, params.id)).title;
    const path = await s.change(`Reopen task: ${short(title)}`, actor(user, body), (tx, data) => engine.reopenTask(tx, data, params.id!, typeof body.previousDate === 'string' && DUE_RE.test(body.previousDate) ? body.previousDate : null));
    return taskOut(s, path, params.id);
  });

  route('POST', '/api/tasks/:space/:id/comments', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const text = commentText(body.text);
    const path = await s.change(`Comment on: ${short(findTask(s.data, params.id).title)}`, actor(user, body), (tx, data) => engine.addComment(tx, data, params.id, user.name, text));
    return taskOut(s, path);
  });

  // Move a task (with its sub-tasks) to another Space: create in one repo, delete in the other.
  route('POST', '/api/tasks/:space/:id/move', async ({ user, params, body }) => {
    const from = access(user, params.space, true);
    const to = access(user, body.space, true);
    if (from === to) fail(400, 'use PATCH to move within a space');
    const root = findTask(from.data, params.id);
    const project = projectAt(to.data, String(body.projectId))?.path || 'inbox';
    const path = await to.change(`Move task from ${from.id}: ${short(root.title)}`, actor(user, body), async tx => {
      const dest = `${project}/${await tx.freeSlug(project, root.path.slice(root.path.lastIndexOf('/') + 1))}`;
      const files = engine.exportTask(from.data, root.path, dest, t => ({ source: t.source || `dodo:${from.id}/${t.path}` }));
      for (const f of files) await tx.write(f.path + '.yaml', f.text);
      return dest;
    });
    await from.change(`Move task to ${to.id}: ${short(root.title)}`, actor(user, body), (tx, data) => engine.deleteTask(tx, data, root.path));
    return { ...apiTask(to, taskAt(to.data, path)!), renamed: { from: `${from.id}/${root.path}`, to: `${to.id}/${path}` } };
  });
}
