// The Settings page's data: each person sees the Google accounts they connected, and what is in their Spaces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRouter } from '../server/api/router.ts';
import { connectionRoutes } from '../server/api/routes/connections.ts';
import { OwnGoogle, type Google } from '../server/google.ts';
import type { User } from '../server/types.ts';
import type { CalendarConnections, Connections, Role } from '../shared/types.ts';

const router = createRouter();
const google = {
  configured: () => true,
  tasksAccount: async (m: string) => (m === 'alex@example.com' ? 'alex@gmail.example' : null),
  accounts: async () => [{ email: 'a@gmail.example', owner: 'alex@example.com' }, { email: 'old@gmail.example', owner: 'alex@example.com' }, { email: 'pat@gmail.example', owner: 'pat@example.com' }],
  calendars: async (a: string) => { if (a.startsWith('old')) throw new Error('connect it again'); return [{ id: 'c1', summary: 'Family', primary: false }, { id: 'c2', summary: 'Work', primary: true }]; },
};
const calendars = [{ space: 'home', id: 'family', google: { account: 'a@gmail.example', calendar: 'c1' } }, { space: 'other', id: 'secret', url: 'https://x' }];
connectionRoutes(router);
const user = (email: string, role: Role, client: string | null = null) => ({ email, name: 'x', client, visible: [{ s: { id: 'home' }, role }], google: new OwnGoogle(google as unknown as Google, email), calendars: calendars.filter(c => c.space === 'home') }) as unknown as User;
const get = <T>(u: User, url: string) => router.dispatch(u, 'GET', url, {}, {}) as Promise<T>;

test('connections: only your own accounts, no other person has them; agents nothing', async () => {
  const owner = user('alex@example.com', 'owner'), member = user('sam@example.com', 'editor');
  assert.deepEqual(await get<Connections>(owner, '/api/connections'), { google: true, owner: true, tasksAccount: 'alex@gmail.example' });
  assert.deepEqual(await get<Connections>(member, '/api/connections'), { google: true, owner: false, tasksAccount: null });
  const all = await get<CalendarConnections>(owner, '/api/connections/calendars');
  assert.deepEqual(all.synced, [{ space: 'home', id: 'family', name: 'Family' }]);
  assert.deepEqual(all.accounts, [{ email: 'a@gmail.example', calendars: [{ id: 'c1', name: 'Family', space: 'home' }, { id: 'c2', name: 'Work', primary: true }] }, { email: 'old@gmail.example', calendars: [], error: 'connect it again' }]);
  assert.deepEqual(await get<CalendarConnections>(member, '/api/connections/calendars'), { synced: [{ space: 'home', id: 'family' }], accounts: [] });
  const other = user('sam@example.com', 'owner'); // an owner too, of a Space they share
  assert.deepEqual((await get<CalendarConnections>(other, '/api/connections/calendars')).accounts, []);
  await assert.rejects(async () => other.google.calendars('a@gmail.example'), /No such account/);
  for (const url of ['/api/connections', '/api/connections/calendars']) await assert.rejects(get(user('alex@example.com', 'owner', 'Claude'), url), /in the app/);
});
