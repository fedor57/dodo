// The signed-in person's own assistant (server/assistants.ts): connect, disconnect, start it now.
// Only for people in the browser: an agent can't connect or start assistants.
import { fail } from '../../errors.ts';
import { ownRequest } from '../own-requests.ts';
import { refOf } from '../../assistants.ts';
import type { User } from '../../types.ts';
import type { Router } from '../router.ts';

const person = (user: User): User => (user.client ? fail(403, 'Only in the app, by the person') : user);

export function assistantRoutes({ route }: Router): void {
  route('GET', '/api/assistant', ({ user }) => person(user).assistant.info());

  route('POST', '/api/assistant', ({ user, body }) => {
    person(user).assistant.connect(body.url, body.token);
    return user.assistant.info();
  });

  route('DELETE', '/api/assistant', ({ user }) => {
    person(user).assistant.disconnect();
    return user.assistant.info();
  });

  route('POST', '/api/assistant/wake', async ({ user, body }) => {
    if (!person(user).assistant.info().connected) fail(400, 'No assistant is connected');
    const { s, n } = await ownRequest(user, body.space, body.number, true);
    user.assistant.wake(refOf(s.id, n), { now: true });
    return { ok: true };
  });
}
