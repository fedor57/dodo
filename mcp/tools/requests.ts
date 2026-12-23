// Requests to the secretary (GitHub issues of the Spaces): the list, one thread, reply, state, close.
import { q } from '../context.ts';
import { ISSUE, S, STATE } from '../schema.ts';
import { dateOut, messageOut, prune } from '../shapes.ts';
import type { IssueLabel } from '../../shared/types.ts';
import type { McpContext } from '../context.ts';
import type { IssueArgs, Tool } from '../schema.ts';

export function requestTools({ api, issueUrl }: McpContext): Tool[] {
  return [
    {
      name: 'dodo_requests',
      description: 'Your own open requests to the secretary (GitHub issues in the Space repos). Requests of other members are private to them and not listed. next says whose turn it is: "secretary" = process it now (new, in progress, or a person answered your question), "you" = waiting for a person. Read dodo_guide topic "secretary" before processing.',
      inputSchema: { type: 'object', properties: { space: S('string', 'Only this Space.') } },
      async run(a: { space?: string }) {
        const list = await api('GET /api/issues', a.space ? `/api/issues?space=${q(a.space)}` : '/api/issues');
        return list.map(i => prune({ space: i.space, number: i.number, title: i.title, state: i.state, next: i.next, answered: i.answered, comments: i.comments, created: dateOut(i.createdAt?.slice(0, 16)), url: i.url }));
      },
    },
    {
      name: 'dodo_get_request',
      description: 'One request: the whole thread (every message with its author, their role and whether they are trusted), attachments, the tasks made from it, the commits that reference it, and the Space\'s conventions.',
      inputSchema: { type: 'object', properties: ISSUE, required: ['space', 'number'] },
      async run(a: IssueArgs) {
        const r = await api('GET /api/issues/:space/:number', issueUrl(a.space, a.number));
        return prune({
          space: r.space, number: r.number, title: r.title, url: r.url, state: r.state, next: r.next,
          messages: r.messages.map(messageOut), attachments: r.attachments, tasks: r.tasks, commits: r.commits,
          conventions: r.conventions,
        });
      },
    },
    {
      name: 'dodo_request_reply',
      description: 'Post in a request\'s thread as the secretary (the dodo bot, signed with your client and the person you act for). To ask a question set state "needs-you"; the person answers in the thread and the request comes back with next = "secretary".',
      inputSchema: { type: 'object', properties: { ...ISSUE, text: S('string', 'Markdown. Short and concrete; number the questions.'), state: STATE }, required: ['space', 'number', 'text'] },
      async run(a: IssueArgs & { text: string; state?: IssueLabel }) { return api('POST /api/issues/:space/:number/comments', `${issueUrl(a.space, a.number)}/comments`, { text: a.text, ...(a.state ? { state: a.state } : {}) }); },
    },
    {
      name: 'dodo_request_state',
      description: 'Set a request\'s state label: "in-progress" when you start on it, "needs-you" when waiting for an answer, "new" to hand it back. Reopens a closed request. Rarely needed: dodo sets in-progress for a run it started, and dodo_request_reply and dodo_request_close set the state themselves.',
      inputSchema: { type: 'object', properties: { ...ISSUE, state: STATE }, required: ['space', 'number', 'state'] },
      async run(a: IssueArgs & { state: IssueLabel }) { return api('POST /api/issues/:space/:number/state', `${issueUrl(a.space, a.number)}/state`, { state: a.state }); },
    },
    {
      name: 'dodo_request_close',
      description: 'Finish a request: dodo posts your summary, adds links to every commit made with request = this number, and closes the issue. The answer lists the requests still waiting for you: none means you are done. Use it also when there was nothing to do (say why). A note in the result: a person wrote meanwhile and the request is still open; read it again.',
      inputSchema: { type: 'object', properties: { ...ISSUE, summary: S('string', 'Markdown, the report people check your work by: each change on a line (created, changed, deleted) with a link to the task and the fields that matter; what you guessed or decided and why; anything left for the person.') }, required: ['space', 'number', 'summary'] },
      async run(a: IssueArgs & { summary: string }) { return api('POST /api/issues/:space/:number/close', `${issueUrl(a.space, a.number)}/close`, { summary: a.summary }); },
    },
  ];
}
