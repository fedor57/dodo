// Calendar events (sources/calendar/<calendar>/<name>.yaml). They come from the calendar sync;
// people (and agents) set only `who` and `name`, which the sync keeps.
import { fail } from '../../errors.ts';
import { access } from '../../identity.ts';
import { serializeEvent } from '../../kinds/event.ts';
import { actor, oneLine, short, whoField } from '../input.ts';
import { apiEvent } from '../shape.ts';
import type { App } from '../../types.ts';
import type { Router } from '../router.ts';

export function eventRoutes({ route }: Router, _app: App): void {
  route('GET', '/api/events/:space', ({ user, params }) => {
    const s = access(user, params.space);
    return [...s.data.events.values()].map(e => apiEvent(s, e)).sort((a, b) => a.start.localeCompare(b.start));
  });

  route('PATCH', '/api/events/:space', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const path = String(body.path || '');
    const old = s.data.events.get(path) ?? fail(404, 'No such event');
    const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k);
    if (!has('who') && !has('name')) fail(400, 'nothing to change: give who and/or name');
    const next = { ...old };
    if (has('who')) next.who = whoField(s, body.who);
    if (has('name')) next.name = body.name == null || body.name === '' ? null : oneLine(body.name, 'name', 60);
    await s.change(`Event: ${short(old.title)}`, actor(user, body), tx => tx.write(path + '.yaml', serializeEvent(next)));
    return apiEvent(s, s.data.events.get(path) ?? next);
  });
}
