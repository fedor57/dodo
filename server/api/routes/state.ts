// Who am I, my Spaces, the whole state the app shows (polled), and sync now.
import { githubConfigured } from '../../github.ts';
import { syncCalendars } from '../../calendar.ts';
import { authMode } from '../../config.ts';
import { inScope } from '../../identity.ts';
import { conventionsOf, stateOf } from '../shape.ts';
import { ymd } from '../../../shared/dates.ts';
import type * as ApiT from '../../../shared/types.ts';
import type { App, User } from '../../types.ts';
import type { Router } from '../router.ts';

export function stateRoutes({ route }: Router, app: App): void {
  const { config } = app;
  route('GET', '/api/me', ({ user }) => ({
    email: user.email, name: user.name, github: githubConfigured(), auth: authMode(config),
    spaces: user.visible.map(({ s, role }) => ({ id: s.id, name: s.data.space.name, role })),
  }));

  route('GET', '/api/spaces', async ({ user }) => Promise.all(user.visible.map(async ({ s, role }) => ({
    id: s.id, name: s.data.space.name, color: s.data.space.color, timezone: s.data.space.timezone, role, repo: s.repo,
    plan: s.data.space.plan, slots: s.data.space.slots, slotsWeekend: s.data.space.slots_weekend,
    members: s.data.space.members.map(m => ({ email: m.email, name: m.name, role: m.role })), problems: s.problems,
    conventions: await conventionsOf(s),
  }))));

  // The state of what a user sees changes only when a Space reloads (its version moves) or the server
  // restarts (BOOT). Clients poll with ?since=<tag>; an unchanged state costs a tiny answer.
  const BOOT = Date.now().toString(36);
  const stateTag = (list: User['visible']): string => `${BOOT}.${app.reminders.version}.${list.map(v => `${v.s.id}:${v.s.version}`).join(',')}`;

  route('GET', '/api/state', async ({ user, query }): Promise<ApiT.StateResponse> => {
    const list = inScope(user, query.space);
    await Promise.race([Promise.all(list.map(v => v.s.maybeRefresh())), new Promise(r => setTimeout(r, 3000))]);
    const tag = stateTag(list);
    if (query.since && query.since === tag) return { unchanged: true, tag };
    return { tag, user: { email: user.email, name: user.name }, auth: authMode(config), github: githubConfigured(), today: ymd(new Date()), spaces: list.map(v => stateOf(v.s, v.role)), reminders: await app.reminders.info() };
  });

  route('POST', '/api/sync', async ({ user, query }) => {
    const list = inScope(user, query.space);
    // calendars too, but the button does not wait for a slow one
    await Promise.all([...list.map(v => v.s.syncNow()), Promise.race([syncCalendars(app, list.map(v => v.s.id)), new Promise(r => setTimeout(r, 8000))])]);
    return { ok: true };
  });
}
