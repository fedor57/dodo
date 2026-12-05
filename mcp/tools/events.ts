// Calendar events: read them, and set the two things people own in them, who and a short name.
// The rest (title, times, place) comes from the calendar and is changed there.
import { q } from '../context.ts';
import { REQUEST, S } from '../schema.ts';
import { fail, prune } from '../shapes.ts';
import { isMemberNamed } from '../../shared/model.ts';
import type { CalEvent, SpaceInfo } from '../../shared/types.ts';
import type { McpContext } from '../context.ts';
import type { Tool } from '../schema.ts';

// An event as the agent sees it: who by member name, no empty fields.
function eventOut(e: CalEvent, sp: SpaceInfo) {
  const name = (email: string) => sp.members.find(m => m.email === email)?.name || email;
  return prune({
    path: e.path, calendar: e.calendar, title: e.title, name: e.name,
    who: e.who === 'all' ? 'All' : e.who ? e.who.map(name) : undefined,
    start: e.start, end: e.end, repeat: e.repeat, except: e.except.length ? e.except : undefined, location: e.location,
  });
}

export function eventTools({ api, spaceFor, withRequest }: McpContext): Tool[] {
  return [
    {
      name: 'dodo_list_events',
      description: 'Calendar events synced into a Space (sources/calendar/...): one per event or recurring series (repeat = RRULE). Each has a path (its id), title, start/end, and who it is for (member names, All, or missing = not decided) and an optional short name for boards. Filter with from/to (YYYY-MM-DD: events, or series, that touch the range) or text (in the title).',
      inputSchema: {
        type: 'object', properties: {
          space: S('string', 'Space id.'), from: S('string', 'YYYY-MM-DD.'), to: S('string', 'YYYY-MM-DD.'), text: S('string', 'Part of the title, any case.'),
        }, required: ['space'],
      },
      async run(a: { space: string; from?: string; to?: string; text?: string }) {
        const sp = await spaceFor(a.space);
        const list = await api('GET /api/events/:space', `/api/events/${q(sp.id)}`);
        const t = a.text?.toLowerCase();
        return list
          .filter(e => !a.to || e.start.slice(0, 10) <= a.to)
          .filter(e => !a.from || !!e.repeat || (e.end || e.start).slice(0, 10) >= a.from)
          .filter(e => !t || e.title.toLowerCase().includes(t))
          .map(e => eventOut(e, sp));
      },
    },
    {
      name: 'dodo_update_event',
      description: 'Set who a calendar event (a whole series) is for, and/or its short name for boards. The calendar sync keeps both; title, times and place come from the calendar and cannot be changed here.',
      inputSchema: {
        type: 'object', properties: {
          space: S('string', 'Space id.'), path: S('string', 'The event\'s path from dodo_list_events.'),
          who: { type: ['string', 'array', 'null'], items: { type: 'string' }, description: 'Member name(s), "All", or null for not decided.' },
          name: { type: ['string', 'null'], description: 'Short name for boards (a few words); null to clear.' },
          ...REQUEST,
        }, required: ['space', 'path'],
      },
      async run(a: { space: string; path: string; who?: string | string[] | null; name?: string | null; request?: number }) {
        const sp = await spaceFor(a.space);
        const body: { path: string; who?: 'all' | string[] | null; name?: string | null } = { path: a.path };
        if (a.who !== undefined) {
          const list = Array.isArray(a.who) ? a.who : a.who ? [a.who] : [];
          body.who = list.some(x => String(x).toLowerCase() === 'all') ? 'all' : list.length ? list.map(x =>
            sp.members.find(m => isMemberNamed(m, String(x)))?.email || fail(`${x} is not a member of ${sp.id} (members: ${sp.members.map(m => m.name || m.email).join(', ')})`)) : null;
        }
        if (a.name !== undefined) body.name = a.name;
        if (body.who === undefined && body.name === undefined) fail('give who and/or name');
        return eventOut(await api('PATCH /api/events/:space', `/api/events/${q(sp.id)}`, withRequest(a, body)), sp);
      },
    },
  ];
}
