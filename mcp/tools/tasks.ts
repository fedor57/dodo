// Tasks: list, read, create (fields or quick-add text), change, complete, reopen, comment, move to
// another Space, delete, and several changes as one commit (dodo_apply).
import { byUrgency, isMemberNamed } from '../../shared/model.ts';
import { q } from '../context.ts';
import { BATCH_OP, OCCURRENCE, REF, REQUEST, S, TASK_FIELDS } from '../schema.ts';
import { dateIn, dateOut, errorMessage, fail, messageOut, prune, taskOut } from '../shapes.ts';
import type { Task, TaskFields } from '../../shared/types.ts';
import type { McpContext } from '../context.ts';
import type { OperationArgs, RefArgs, RequestArg, TaskFieldArgs, Tool } from '../schema.ts';

export function taskTools({ api, taskUrl, issueUrl, withRequest, spaces, spaceFor, resolveProject, fieldsIn }: McpContext): Tool[] {
  return [
    {
      name: 'dodo_list_tasks',
      description: 'Open tasks, most urgent first (priority, then closeness of deadline/due, then name). Notes are shortened; use dodo_get_task for everything.',
      inputSchema: {
        type: 'object', properties: {
          space: S('string', 'Only this Space.'),
          project: S('string', 'Only this project (id or name), including its sub-projects.'),
          search: S('string', 'Words that must all appear in the title or notes (case-insensitive).'),
          who: S('string', 'Member name or email: tasks that concern them (including All and not decided).'),
          due_by: S('string', 'Only tasks with a due date or deadline on or before YYYY-MM-DD (overdue included).'),
          limit: S('number', 'Default 100.'),
        },
      },
      async run(a: { space?: string; project?: string; search?: string; who?: string; due_by?: string; limit?: number }) {
        const space = a.space ? (await spaceFor(a.space)).id : null;
        let list = await api('GET /api/tasks', space ? `/api/tasks?space=${q(space)}` : '/api/tasks');
        if (a.project) {
          const p = await resolveProject(space || (await spaceFor()).id, a.project);
          list = list.filter(t => t.space === p.space && (t.projectId === p.id || t.projectId.startsWith(p.id + '/')));
        }
        if (a.search) {
          const words = a.search.toLowerCase().split(/\s+/).filter(Boolean);
          list = list.filter(t => words.every(w => `${t.title}\n${t.description}`.toLowerCase().includes(w)));
        }
        if (a.who) { // by email or member name; everyone (All) and not decided concern them too
          const who = a.who.toLowerCase();
          const emails = new Set((await spaces()).flatMap(s => s.members).filter(m => isMemberNamed(m, who)).map(m => m.email.toLowerCase()));
          list = list.filter(t => t.who === null || t.who === 'all' || t.who.some(e => emails.has(e.toLowerCase()) || e.toLowerCase() === who));
        }
        if (a.due_by) {
          const to = dateIn(a.due_by, 'due_by').slice(0, 10);
          list = list.filter(t => (t.due && t.due.date.slice(0, 10) <= to) || (t.deadline && t.deadline <= to));
        }
        list.sort(byUrgency(new Date().toLocaleDateString('sv')));
        const n = a.limit || 100;
        return { count: list.length, tasks: list.slice(0, n).map(t => taskOut(t)), ...(list.length > n ? { more: list.length - n } : {}) };
      },
    },
    {
      name: 'dodo_list_completed',
      description: 'Completed tasks, newest first, from the archive too: what was done in a range of dates (at most 366 days; default the last year). Ids of archived tasks start with "archive/": dodo_get_task reads them, dodo_reopen_task brings them back. Completions of repeating tasks are not listed: dodo_get_task shows them (ticks). years: the years with something completed in the project.',
      inputSchema: {
        type: 'object', properties: {
          space: S('string', 'Space id.'),
          project: S('string', 'Only this project (id or name), including its sub-projects.'),
          from: S('string', 'YYYY-MM-DD, inclusive.'), to: S('string', 'YYYY-MM-DD, inclusive; default today.'),
          limit: S('number', 'Default 100.'),
        }, required: ['space'],
      },
      async run(a: { space: string; project?: string; from?: string; to?: string; limit?: number }) {
        const space = (await spaceFor(a.space)).id;
        // A deleted project is not in the list any more, but its path still finds what was done in it.
        const project = a.project && (/^(archive|projects)\//.test(a.project) ? a.project : (await resolveProject(space, a.project)).id);
        const query = Object.entries({ project, sub: project && '1', from: a.from && dateIn(a.from, 'from').slice(0, 10), to: a.to && dateIn(a.to, 'to').slice(0, 10) }).flatMap(([k, v]) => (v ? [`${k}=${q(v)}`] : []));
        const r = await api('GET /api/completed/:space', `/api/completed/${q(space)}?${query.join('&')}`);
        const n = a.limit || 100;
        return prune({
          from: r.from, to: r.to, count: r.tasks.length, tasks: r.tasks.slice(0, n).map(t => ({ ...taskOut(t), done: t.day })),
          more: r.tasks.length > n ? r.tasks.length - n : undefined, years: r.years,
        });
      },
    },
    {
      name: 'dodo_get_task',
      description: 'One task with its full notes, comments and dates, plus its open sub-tasks. ticks: how often a repeating task was done, and the last 10 occurrences with when each was done. Also a task in the archive (id from dodo_list_completed), with all its sub-tasks. With history: its past changes (who, when, what lines) and the conversations of the requests they were made for, in the same call.',
      inputSchema: { type: 'object', properties: { ...REF, history: S('boolean', 'Add the past changes and the requests behind them.') }, required: ['space', 'id'] },
      async run(a: RefArgs & { history?: boolean }) {
        const t = await api('GET /api/tasks/:space/:id', taskUrl(a.space, a.id));
        const subs = t.subtasks ?? (await api('GET /api/tasks', `/api/tasks?space=${q(a.space)}`)).filter(x => x.parentId === t.id);
        const task = { ...taskOut(t, { full: true }), subtasks: subs.length ? subs.map(x => taskOut(x)) : undefined };
        if (!a.history) return task;
        const changes = await api('GET /api/tasks/:space/:id/history', `${taskUrl(a.space, a.id)}/history`);
        // The last few requests, for context: looked up, not taken on. One that can't be read is left out.
        const numbers = [...new Set(changes.flatMap(c => c.request ?? []))].slice(0, 3);
        const requests = (await Promise.all(numbers.map(n => api('GET /api/issues/:space/:number', `${issueUrl(a.space, n)}?peek=1`).catch(() => null))))
          .flatMap(r => (r ? [{ number: r.number, title: r.title, state: r.state, messages: r.messages.map(messageOut) }] : []));
        return prune({ ...task, history: changes, requests });
      },
    },
    {
      name: 'dodo_create_task',
      description: 'Create a task. Only title is required; it goes to the Inbox of your first writable Space unless space/project say otherwise.',
      inputSchema: { type: 'object', properties: { space: S('string', 'Space id; default: your first writable Space.'), ...TASK_FIELDS, goal: S('string', 'A goal of the same Space ("goals/<name>") to link the task to, in the same commit, or of the person\'s own Space ("<space>:goals/<name>", which people in the task\'s Space do not see): its completion will count as the goal\'s progress.'), ...REQUEST }, required: ['title'] },
      async run(a: { space?: string; goal?: string } & TaskFieldArgs & RequestArg) {
        const space = (await spaceFor(a.space)).id;
        const { space: _, goal, ...rest } = a;
        return taskOut(await api('POST /api/tasks', '/api/tasks', { space, ...(goal ? { goal } : {}), ...(await fieldsIn(space, rest)) }), { full: true });
      },
    },
    {
      name: 'dodo_quick_add',
      description: 'Create a task from one line in the app\'s quick-add syntax: dates in words, English or Russian ("tomorrow 10am", "every 25th"), #Project, /Section, p1-p3, "{deadline date}". Good for natural input; use dodo_create_task for exact fields (who, name, rhythm).',
      inputSchema: { type: 'object', properties: { text: S('string', 'e.g. "Pay rent every 25th #Money p2"'), space: S('string', 'Space when no #Project names one.'), ...REQUEST }, required: ['text'] },
      async run(a: { text: string; space?: string } & RequestArg) {
        return taskOut(await api('POST /api/quick-add', '/api/quick-add', withRequest(a, { text: a.text, ...(a.space ? { space: (await spaceFor(a.space)).id } : {}) })), { full: true });
      },
    },
    {
      name: 'dodo_update_task',
      description: 'Change fields of a task; only the given fields change, null clears one. A title change renames the file and rewrites links (the result shows the new id). Moving to another project or making it a sub-task works here too.',
      inputSchema: { type: 'object', properties: { ...REF, ...TASK_FIELDS, ...REQUEST }, required: ['space', 'id'] },
      async run(a: RefArgs & TaskFieldArgs) {
        const { space, id, ...rest } = a;
        const current = await api('GET /api/tasks/:space/:id', taskUrl(space, id));
        return taskOut(await api('PATCH /api/tasks/:space/:id', taskUrl(space, id), await fieldsIn(space, rest, current)), { full: true });
      },
    },
    {
      name: 'dodo_complete_task',
      description: 'Complete a task (and its open sub-tasks). A recurring task moves to its next occurrence instead, and the completed one gets a tick (dodo_get_task, ticks). With occurrence and when: record an earlier occurrence that was done but not ticked; the dates stay.',
      inputSchema: { type: 'object', properties: { ...REF, occurrence: S('string', 'Repeating task: the due date of an earlier occurrence, YYYY-MM-DD or YYYY-MM-DD HH:MM.'), when: S('string', 'With occurrence: when it was done, YYYY-MM-DD or YYYY-MM-DD HH:MM; default now.'), ...REQUEST }, required: ['space', 'id'] },
      async run(a: RefArgs & { occurrence?: string; when?: string }) {
        if (a.when && !a.occurrence) fail('when needs occurrence: the due date of the occurrence that was done');
        const due = a.occurrence && dateIn(a.occurrence, 'occurrence');
        const body: { due?: string; past?: string | true } = due ? { due, past: a.when ? dateOut(dateIn(a.when, 'when'))! : true } : {};
        return taskOut(await api('POST /api/tasks/:space/:id/complete', `${taskUrl(a.space, a.id)}/complete`, withRequest(a, body)), { full: !!due });
      },
    },
    {
      name: 'dodo_reopen_task',
      description: 'Mark a completed task as not done. A task in the archive (id "archive/...") returns to its project, or to the Inbox when the project is gone: use the new id in the result. A repeating task needs occurrence: that tick is taken back, and the task returns to that date when it was the latest one.',
      inputSchema: { type: 'object', properties: { ...REF, occurrence: S('string', `What was not done: ${OCCURRENCE}.`), ...REQUEST }, required: ['space', 'id'] },
      async run(a: RefArgs & { occurrence?: string }) {
        return taskOut(await api('POST /api/tasks/:space/:id/reopen', `${taskUrl(a.space, a.id)}/reopen`, withRequest(a, a.occurrence ? { previousDate: dateIn(a.occurrence, 'occurrence') } : {})), { full: !!a.occurrence });
      },
    },
    {
      name: 'dodo_comment',
      description: 'Add a comment to a task, signed with the name of the person you act for. (To answer a request, use dodo_request_reply.)',
      inputSchema: { type: 'object', properties: { ...REF, text: S('string', 'Markdown.'), ...REQUEST }, required: ['space', 'id', 'text'] },
      async run(a: RefArgs & { text: string }) { const t = await api('POST /api/tasks/:space/:id/comments', `${taskUrl(a.space, a.id)}/comments`, withRequest(a, { text: a.text })) as Task; /* a comment never moves the task */ return { space: t.space, id: t.id, comments: t.comments.length }; },
    },
    {
      name: 'dodo_move_task_to_space',
      description: 'Move a task with its sub-tasks to another Space (within a Space use dodo_update_task with project).',
      inputSchema: { type: 'object', properties: { ...REF, to_space: S('string', 'Target Space id.'), project: S('string', 'Target project id or name; default its Inbox.'), ...REQUEST }, required: ['space', 'id', 'to_space'] },
      async run(a: RefArgs & { to_space: string; project?: string }) {
        const to = (await spaceFor(a.to_space)).id;
        const projectId = a.project ? (await resolveProject(to, a.project)).id : 'inbox';
        return taskOut(await api('POST /api/tasks/:space/:id/move', `${taskUrl(a.space, a.id)}/move`, withRequest(a, { space: to, projectId })));
      },
    },
    {
      name: 'dodo_delete_task',
      description: 'Delete a task and its sub-tasks (the files are removed in a commit, so git history still has them). Prefer completing tasks that were done.',
      inputSchema: { type: 'object', properties: { ...REF, ...REQUEST }, required: ['space', 'id'] },
      async run(a: RefArgs) { return api('DELETE /api/tasks/:space/:id', taskUrl(a.space, a.id), withRequest(a, {})); },
    },
    {
      name: 'dodo_apply',
      description: 'Several task changes at once, checked together and saved as ONE commit: all of them or none. Use it for a request that leads to several changes, and for cleanups. Operations run in order; name a created task with "as" and refer to it later as "$name" (e.g. as parent). dry_run checks everything without saving.',
      inputSchema: {
        type: 'object', properties: {
          space: S('string', 'Space id.'),
          message: S('string', 'Commit message, e.g. "Plan the school trip".'),
          operations: {
            type: 'array', description: 'In order. create: task fields (title required), optional as. update: id plus the fields to change. complete / reopen / delete: id (reopen a repeating task: also occurrence). comment: id and text.',
            items: {
              type: 'object', properties: {
                op: BATCH_OP,
                id: S('string', 'Task id, or "$name" of a task created earlier in this list.'),
                as: S('string', 'For create: a name for later operations.'),
                text: S('string', 'For comment.'),
                occurrence: S('string', `For reopen: ${OCCURRENCE}.`),
                ...TASK_FIELDS,
              }, required: ['op'],
            },
          },
          dry_run: S('boolean', 'Check only; nothing is saved.'),
          ...REQUEST,
        }, required: ['space', 'operations'],
      },
      async run(a: { space: string; message?: string; operations?: OperationArgs[]; dry_run?: boolean } & RequestArg) {
        const space = (await spaceFor(a.space)).id;
        const ops = [];
        for (const [i, o] of (a.operations || []).entries()) {
          const { op, id, as, text, occurrence, request: _r, ...rest } = o;
          try {
            const current = op === 'update' && id && !id.startsWith('$') ? await api('GET /api/tasks/:space/:id', taskUrl(space, id)) : null;
            const all: TaskFields & RequestArg = ['create', 'update'].includes(op) ? await fieldsIn(space, rest, current) : {};
            const { request: _x, ...fields } = all;
            ops.push(prune({ op, id, as, text, occurrence, fields: Object.keys(fields).length ? fields : undefined }));
          } catch (e) { fail(`operation ${i + 1} (${op}): ${errorMessage(e)}`); }
        }
        const r = await api('POST /api/batch', '/api/batch', withRequest(a, { space, message: a.message, ops, dry_run: !!a.dry_run }));
        return r.dry_run ? r : { ok: true, results: r.results.map(x => prune({
          op: x.op, id: x.id, from: 'from' in x && x.from !== x.id ? x.from : undefined, deleted: 'deleted' in x ? x.deleted : undefined,
          title: 'task' in x && x.task && 'title' in x.task ? x.task.title : undefined,
        })) };
      },
    },
  ];
}
