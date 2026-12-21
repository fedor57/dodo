// Reminders through Google Tasks (server/reminders.ts): the signed-in person's Google tasks that no
// dodo task is linked to, and adopting one (link it to a task, or make a task from it).
import { access } from '../../identity.ts';
import { actor } from '../input.ts';
import { taskOut } from '../shape.ts';
import { findTask, findProject } from '../../engine.ts';
import { fail } from '../../errors.ts';
import type { App } from '../../types.ts';
import type { Router } from '../router.ts';

export function reminderRoutes({ route }: Router, app: App): void {
  route('GET', '/api/reminders/unlinked', ({ user }) => app.reminders.unlinked(user.email));

  route('POST', '/api/reminders/adopt', async ({ user, body }) => {
    const s = access(user, body.space, true);
    const google = typeof body.google === 'string' && body.google ? body.google : fail(400, 'google: the Google task id is required');
    const path = body.id == null || body.id === '' ? null : findTask(s.data, String(body.id)).path;
    const project = body.projectId == null || body.projectId === '' ? null : findProject(s.data, String(body.projectId)).path;
    return taskOut(s, await app.reminders.adopt(user.email, google, s, actor(user, body), path, project));
  });
}
