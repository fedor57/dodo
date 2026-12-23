// What the Settings page shows about Google: the person's Google Tasks account, the calendars synced
// into their Spaces, and the accounts they connected themselves with all their calendars.
// Only for people in the browser. Connecting itself is /google/connect (http/google.ts).
import { fail } from '../../errors.ts';
import type { User } from '../../types.ts';
import type { Router } from '../router.ts';

export const ownsASpace = (user: User): boolean => user.visible.some(v => v.role === 'owner');
const inBrowser = (user: User): void => { if (user.client) fail(403, 'Only in the app, by the person'); };

export function connectionRoutes({ route }: Router): void {
  route('GET', '/api/connections', async ({ user }) => {
    inBrowser(user);
    return { google: user.google.configured(), owner: ownsASpace(user), tasksAccount: user.google.configured() ? await user.google.tasksAccount() : null };
  });

  route('GET', '/api/connections/calendars', async ({ user }) => {
    inBrowser(user);
    const accounts = user.google.configured() ? await Promise.all((await user.google.accounts()).map(async email => {
      try {
        return { email, calendars: (await user.google.calendars(email)).map(c => {
          const space = user.calendars.find(u => u.google?.account === email && u.google.calendar === c.id)?.space;
          return { id: c.id, name: c.summary, ...(c.primary ? { primary: true as const } : {}), ...(space ? { space } : {}) };
        }) };
      } catch (e) { return { email, calendars: [], error: (e as Error).message }; }
    })) : [];
    const synced = user.calendars.map(u => {
      const name = accounts.find(a => a.email === u.google?.account)?.calendars.find(c => c.id === u.google?.calendar)?.name;
      return { space: u.space, id: u.id, ...(name ? { name } : {}) };
    });
    return { synced, accounts };
  });
}
