// Google tasks dodo did not make: the signed-in person's open Google tasks with no dodo task linked,
// and adopting one into dodo (server/reminders.ts). Deciding what to adopt is the planner's job, with
// the person; nothing is imported by itself.
import { REQUEST, S } from '../schema.ts';
import { prune, taskOut } from '../shapes.ts';
import type { McpContext } from '../context.ts';
import type { RequestArg, Tool } from '../schema.ts';

export function reminderTools({ api, spaceFor, resolveProject, withRequest }: McpContext): Tool[] {
  return [
    {
      name: 'dodo_google_tasks',
      description: 'Your open Google Tasks that no dodo task is linked to (made in Google, not by dodo): id, list, title, date, time, deadline, repeat, notes. Needs Google Tasks connected (the Google page in the app). Adopt one with dodo_google_task_adopt.',
      inputSchema: { type: 'object', properties: {} },
      async run() {
        const list = await api('GET /api/reminders/unlinked', '/api/reminders/unlinked');
        return list.map(g => prune({ ...g }));
      },
    },
    {
      name: 'dodo_google_task_adopt',
      description: 'Bring one of your Google tasks (dodo_google_tasks) into dodo: link it to an existing task (id), or create a task from it (title, notes, date, time as remind_at, repeat) in project (default the Inbox). The Google task is kept and becomes that task\'s reminder for you; no duplicate. It needs a date in Google.',
      inputSchema: {
        type: 'object', properties: {
          google: S('string', 'The Google task id (from dodo_google_tasks).'), space: S('string', 'Space id.'),
          id: S('string', 'An existing dodo task to link it to; leave out to create one.'), project: S('string', 'Where a created task goes: project id or name; default the Inbox.'),
          ...REQUEST,
        }, required: ['google', 'space'],
      },
      async run(a: { google: string; space: string; id?: string; project?: string } & RequestArg) {
        const space = (await spaceFor(a.space)).id;
        const projectId = a.project ? (await resolveProject(space, a.project)).id : undefined;
        return taskOut(await api('POST /api/reminders/adopt', '/api/reminders/adopt', withRequest(a, { google: a.google, space, ...(a.id ? { id: a.id } : {}), ...(projectId ? { projectId } : {}) })), { full: true });
      },
    },
  ];
}
