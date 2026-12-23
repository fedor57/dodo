// Requests to the secretary (GitHub issues of a Space): the capture box, the list with whose turn
// it is, one request with its thread, replies, state labels, and closing with a summary. A person's
// request or reply wakes their assistant (server/assistants.ts). Everyone sees only their own
// requests (api/own-requests.ts).
import { fail } from '../../errors.ts';
import { projectAt, taskAt } from '../../engine.ts';
import { refOf } from '../../assistants.ts';
import { inScope } from '../../identity.ts';
import { attribute, nextFor, footerFor, personFooter, stripMarkers, issueLabel, issueUrl, repoUrl } from '../../requests.ts';
import { hasRequests, ownOf, ownRequest, requestSpace, type RequestSpace } from '../own-requests.ts';
import { requiredText } from '../input.ts';
import { conventionsOf } from '../shape.ts';
import type * as ApiT from '../../../shared/types.ts';
import type { IssueItem } from '../../github.ts';
import type { User } from '../../types.ts';
import type { Router } from '../router.ts';

// A message as this person's secretary should take it: only their own words are instructions. What
// others wrote in the thread (on GitHub) is information.
function messageFor(user: User, s: RequestSpace, post: Parameters<typeof attribute>[1], bot: string): ApiT.Message {
  const m = attribute(s, post, bot);
  return { ...m, trusted: m.trusted && m.from.email?.toLowerCase() === user.email.toLowerCase() };
}

// Requests (issues) with: next = secretary | you | none.
const issueOut = (s: RequestSpace, { post: _, ...i }: IssueItem, next: ApiT.Next): ApiT.Issue => ({ space: s.id, ...i, next });
async function withNext(user: User, s: RequestSpace, i: IssueItem): Promise<ApiT.Issue> {
  if (i.state !== 'needs-you') return issueOut(s, i, nextFor(i.state, []));
  const bot = await s.issues.botIdentity();
  const comments = await s.issues.recentComments(i.number, i.updatedAt);
  const next = nextFor(i.state, comments.map(c => messageFor(user, s, c, bot)));
  return { ...issueOut(s, i, next), ...(next === 'secretary' ? { answered: true } : {}) };
}

const DONE_SHOWN = 10;

// The same send twice (a double click, a retry after a lost answer) is done once: `key` names the
// send, and for an hour the same person's same key gets the first one's answer. Failures are not kept.
const sent = new Map<string, Promise<unknown>>();
function once<T>(user: User, what: string, key: unknown, run: () => Promise<T>): Promise<T> {
  if (typeof key !== 'string' || !key) return run();
  const id = JSON.stringify([user.email, what, key.slice(0, 100)]);
  const known = sent.get(id) as Promise<T> | undefined; // what names the endpoint, so the type is the same
  if (known) return known;
  const p = run();
  sent.set(id, p);
  p.then(() => setTimeout(() => sent.delete(id), 3600000).unref(), () => sent.delete(id));
  return p;
}

const UNREAD_NOTE = 'A new reply arrived that you have not read, so the request stays open. Read it with dodo_get_request and continue.';

// [[path]] in a thread post -> a Markdown link to the task or project: in the app when the
// config has publicUrl, else to the file on GitHub. Unknown paths stay as they are.
function linkify(base: string, s: RequestSpace, text: string): string {
  return text.replace(/\[\[([^\]\n]+)\]\]/g, (all: string, ref: string) => {
    const t = taskAt(s.data, ref), p = t ? undefined : projectAt(s.data, ref);
    const item = t || p;
    if (!item) return all;
    const title = item.title.replace(/[[\]]/g, '');
    const href = base ? `${base}/#/${t ? 'task' : 'project'}/${encodeURIComponent(s.id)}/${ref.split('/').map(encodeURIComponent).join('/')}`
      : repoUrl(s.repo, `blob/HEAD/${ref}${t ? '.yaml' : '/project.yaml'}`);
    return `[${title}](${href})`;
  });
}

export function issueRoutes({ route }: Router): void {
  // dodo marks a request as in progress when the run it started reads it. In the background, but
  // before any later state change of the same request (settled).
  const marking = new Map<string, Promise<void>>();
  const markInProgress = (s: RequestSpace, n: number): void => {
    const ref = refOf(s.id, n);
    const p = s.issues.setState(n, 'in-progress').catch(e => console.error('issues:', (e as Error).message)).finally(() => { if (marking.get(ref) === p) marking.delete(ref); });
    marking.set(ref, p);
  };
  const settled = async (ref: string): Promise<void> => { await marking.get(ref); };

  // What an agent that finished a request does next, so it need not ask. Nothing: its run is over.
  // From lists up to a minute old: what is written through dodo is in them at once.
  const whatNext = async (user: User): Promise<ApiT.Waiting[]> => {
    const spaces = user.visible.filter(v => v.role !== 'viewer').map(v => v.s).filter(hasRequests);
    const lists = await Promise.allSettled(spaces.map(async s => Promise.all((await ownOf(user, s, s.issues.list(60000))).map(i => withNext(user, s, i)))));
    const waiting = lists.flatMap(r => (r.status === 'fulfilled' ? r.value : [])).filter(i => i.next === 'secretary')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(i => ({ space: i.space, number: i.number, title: i.title }));
    if (!waiting.length) user.assistant.finished();
    return waiting;
  };

  // Capture box: unstructured input -> a GitHub issue in the Space, created by the bot.
  route('POST', '/api/capture', async ({ user, body }) => {
    const s = requestSpace(user, body.space, true);
    const text = requiredText(body.text, 'text', 50000);
    const title = String(body.title || '').trim().slice(0, 200) || text.split('\n')[0]!.slice(0, 80);
    return once(user, `capture ${s.id}`, body.key, async () => {
      const issue = await s.issues.create({ title, body: stripMarkers(text) + personFooter(user) });
      const ref = refOf(s.id, issue.number);
      if (!user.client) user.assistant.wake(ref);
      const assistant = user.assistant.status(ref);
      return { space: s.id, ...issue, next: 'secretary', ...(assistant ? { assistant } : {}) };
    });
  });

  route('GET', '/api/issues', async ({ user, query }) => {
    const list = inScope(user, query.space).map(v => v.s).filter(hasRequests);
    const values = <T>(res: PromiseSettledResult<T[]>[]): T[] => res.flatMap(r => {
      if (r.status === 'fulfilled') return r.value;
      console.error('issues:', (r.reason as Error | undefined)?.message);
      return [];
    });
    if (query.done) {
      const last = values(await Promise.allSettled(list.map(async s => (await ownOf(user, s, s.issues.listClosed())).map(i => ({ s, i })))))
        .sort((a, b) => b.i.updatedAt.localeCompare(a.i.updatedAt)).slice(0, DONE_SHOWN);
      return last.map(({ s, i }) => issueOut(s, i, 'none'));
    }
    const open = values(await Promise.allSettled(list.map(s => ownOf(user, s, s.issues.list()).then(is => Promise.all(is.map(i => withNext(user, s, i)))))));
    return open.map(i => {
      const assistant = i.next === 'secretary' ? user.assistant.status(refOf(i.space, i.number)) : undefined;
      return assistant ? { ...i, assistant } : i;
    });
  });

  // One request: the attributed thread, the tasks made from it, the commits that reference it,
  // and the Space's own conventions for agents.
  route('GET', '/api/issues/:space/:number', async ({ user, params, query }) => {
    const { s, n } = await ownRequest(user, params.space, params.number);
    const work = !!user.client && !query.peek;
    if (work) user.assistant.read(refOf(s.id, n)); // before the fetch: a reply during it counts as unread
    const [i, bot] = await Promise.all([s.issues.get(n), s.issues.botIdentity()]);
    const messages = [i.post, ...i.comments].map(p => messageFor(user, s, p, bot));
    const url = issueUrl(s.repo, n);
    const next = nextFor(i.state, messages);
    if (work && next === 'secretary' && i.state !== 'in-progress' && user.assistant.running()) { markInProgress(s, n); i.state = 'in-progress'; }
    const conventions = await conventionsOf(s);
    return {
      space: s.id, number: i.number, title: i.title, url: i.url, state: i.state, next,
      createdAt: i.createdAt, updatedAt: i.updatedAt,
      messages,
      attachments: [...new Set(messages.flatMap(m => [...m.text.matchAll(/!\[[^\]]*\]\((https?:[^)\s]+)\)|<img [^>]*src="(https?:[^"]+)"/g)].map(x => x[1] || x[2])))],
      tasks: s.data.tasks.filter(t => t.source === url).map(t => ({ id: t.path, title: t.title, done: !!t.done })),
      commits: (await s.commitsFor(n)).map(c => ({ sha: c.sha.slice(0, 7), subject: c.subject })),
      conventions,
    };
  });

  // Reply in the thread as the bot: signed as the secretary for agents, as the person in the app.
  // state (optional) moves the label: an agent asking a question sets needs-you. It is checked
  // before anything is posted.
  route('POST', '/api/issues/:space/:number/comments', async ({ user, params, body }) => {
    const { s, n } = await ownRequest(user, params.space, params.number, true);
    const text = requiredText(stripMarkers(String(body.text || '')), 'text', 50000);
    const state = body.state ? issueLabel(body.state) : null;
    const ref = refOf(s.id, n);
    return once(user, `reply ${ref}`, body.key, async () => {
      const r = await s.issues.comment(n, linkify(user.server.publicUrl, s, text) + footerFor(user));
      if (!user.client) {
        user.assistant.replied(ref);
        if (state) await s.issues.setState(n, state, { reopen: true });
        else await s.issues.reopenIfClosed(n);
        user.assistant.wake(ref);
        return { ok: true, url: r.url, ...(state ? { state } : {}) };
      }
      const unread = state === 'needs-you' && user.assistant.isUnread(ref);
      const now = unread ? 'new' : state;
      await settled(ref);
      if (now) await s.issues.setState(n, now);
      if (state === 'needs-you') user.assistant.handled(ref);
      return { ok: true, url: r.url, ...(now ? { state: now } : {}), ...(unread ? { note: UNREAD_NOTE } : {}), ...(state === 'needs-you' ? { waiting: await whatNext(user) } : {}) };
    });
  });

  route('POST', '/api/issues/:space/:number/state', async ({ user, params, body }) => {
    const state = issueLabel(body.state);
    const { s, n } = await ownRequest(user, params.space, params.number, true);
    await settled(refOf(s.id, n));
    await s.issues.setState(n, state, { reopen: true });
    if (user.client && state === 'needs-you') user.assistant.handled(refOf(s.id, n));
    return { ok: true, state };
  });

  // Done: post the summary and close. The links to the commits that reference the issue are added to
  // it once they are pushed (a pull before the push can change them).
  route('POST', '/api/issues/:space/:number/close', async ({ user, params, body }) => {
    const { s, n } = await ownRequest(user, params.space, params.number, true);
    const summary = requiredText(stripMarkers(String(body.summary || '')), 'summary', 50000);
    const text = linkify(user.server.publicUrl, s, summary);
    const commits = await s.commitsFor(n);
    const r = await s.issues.comment(n, text + footerFor(user));
    const addLinks = async (): Promise<void> => {
      await s.syncNow();
      if (s.sync.error) throw new Error(`the commits of #${n} are not pushed yet, so its report has no links`);
      const list = (await s.commitsFor(n)).map(c => `- [\`${c.sha.slice(0, 7)}\`](${repoUrl(s.repo, `commit/${c.sha}`)}) ${c.subject}`).join('\n');
      await s.issues.editComment(n, r.id, `${text}\n\n**Changes**\n${list}${footerFor(user)}`);
    };
    // A person's reply that the agent has not read keeps the request open, also one that comes
    // while it is being closed.
    const ref = refOf(s.id, n), unread = () => !!user.client && user.assistant.isUnread(ref);
    await settled(ref);
    if (!unread()) await s.issues.setState(n, null, { close: true });
    const keep = unread();
    if (keep) await s.issues.setState(n, 'new', { reopen: true });
    user.assistant.handled(ref);
    if (commits.length) addLinks().catch(e => console.error(`[${s.id}] ${(e as Error).message}`));
    return { ok: true, url: r.url, commits: commits.length, ...(keep ? { note: UNREAD_NOTE } : {}), ...(user.client ? { waiting: await whatNext(user) } : {}) };
  });
}
