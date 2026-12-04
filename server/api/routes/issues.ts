// Requests to the secretary (GitHub issues of a Space): the capture box, the list with whose turn
// it is, one request with its thread, replies, state labels, and closing with a summary.
import { fail } from '../../errors.ts';
import { projectAt, taskAt } from '../../engine.ts';
import { githubConfigured, createIssue, listIssues, getIssue, recentComments, commentOnIssue, setIssueState, botIdentity, issueLabel, issueUrl, repoUrl } from '../../github.ts';
import { access, inScope } from '../../identity.ts';
import { attribute, nextFor, footerFor, personFooter, stripMarkers } from '../../requests.ts';
import { requiredText } from '../input.ts';
import { conventionsOf } from '../shape.ts';
import type * as ApiT from '../../../shared/types.ts';
import type { Space } from '../../store.ts';
import type { App, Config, User } from '../../types.ts';
import type { Router } from '../router.ts';

type ListedIssue = Awaited<ReturnType<typeof listIssues>>[number];
/** A Space with a GitHub repo. */
type RepoSpace = Space & { repo: string };

// Requests (issues) with whose turn it is: next = secretary | you | none.
async function withNext(s: RepoSpace, i: ListedIssue): Promise<ApiT.Issue> {
  if (i.state !== 'needs-you') return { space: s.id, ...i, next: nextFor(i.state, []) };
  const bot = await botIdentity(s.repo);
  const comments = await recentComments(s.repo, i.number, i.updatedAt);
  const next = nextFor(i.state, comments.map(c => attribute(s, c, bot)));
  return { space: s.id, ...i, next, ...(next === 'secretary' ? { answered: true } : {}) };
}

function requestSpace(user: User, id: unknown, write = false): RepoSpace {
  const s = access(user, id, write);
  if (!s.repo) fail(400, `Space ${s.id} has no GitHub repo, so it has no requests`);
  if (!githubConfigured()) fail(503, 'GitHub is not configured on the server');
  return s as RepoSpace;
}

// [[path]] in a thread post -> a Markdown link to the task or project: in the app when the
// config has publicUrl, else to the file on GitHub. Unknown paths stay as they are.
function linkify(config: Config, s: RepoSpace, text: string): string {
  const base = (config.publicUrl || '').replace(/\/+$/, '');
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
const issueNo = (n: unknown): number => (/^\d+$/.test(String(n)) ? Number(n) : fail(400, 'bad issue number'));

export function issueRoutes({ route }: Router, { config }: App): void {
  // Capture box: unstructured input -> a GitHub issue in the Space, created by the bot.
  route('POST', '/api/capture', async ({ user, body }) => {
    const s = access(user, body.space, true);
    if (!s.repo) fail(400, 'This space has no GitHub repo configured');
    const text = requiredText(body.text, 'text', 50000);
    const title = String(body.title || '').trim().slice(0, 200) || text.split('\n')[0]!.slice(0, 80);
    const issue = await createIssue(s.repo, {
      title,
      body: stripMarkers(text) + personFooter(user),
    });
    return { space: s.id, ...issue, next: 'secretary' };
  });

  route('GET', '/api/issues', async ({ user, query }) => {
    const list = inScope(user, query.space).flatMap(v => (v.s.repo ? [v.s as RepoSpace] : []));
    if (!githubConfigured()) return [];
    const res = await Promise.allSettled(list.map(s => listIssues(s.repo).then(is => Promise.all(is.map(i => withNext(s, i))))));
    for (const r of res) if (r.status === 'rejected') console.error('issues:', (r.reason as Error | undefined)?.message);
    return res.flatMap(r => (r.status === 'fulfilled' ? r.value : []));
  });

  // One request: the attributed thread, the tasks made from it, the commits that reference it,
  // and the Space's own conventions for agents.
  route('GET', '/api/issues/:space/:number', async ({ user, params }) => {
    const s = requestSpace(user, params.space);
    const n = issueNo(params.number);
    const [i, bot] = await Promise.all([getIssue(s.repo, n), botIdentity(s.repo)]);
    const messages = [i.post, ...i.comments].map(p => attribute(s, p, bot));
    const url = issueUrl(s.repo, n);
    const conventions = await conventionsOf(s);
    return {
      space: s.id, number: i.number, title: i.title, url: i.url, state: i.state, next: nextFor(i.state, messages),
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
    const s = requestSpace(user, params.space, true);
    const n = issueNo(params.number);
    const text = requiredText(stripMarkers(String(body.text || '')), 'text', 50000);
    const state = body.state ? issueLabel(body.state) : null;
    const r = await commentOnIssue(s.repo, n, linkify(config, s, text) + footerFor(user));
    if (state) await setIssueState(s.repo, n, state);
    return { ok: true, url: r.url, ...(state ? { state } : {}) };
  });

  route('POST', '/api/issues/:space/:number/state', async ({ user, params, body }) => {
    const s = requestSpace(user, params.space, true);
    const state = issueLabel(body.state);
    await setIssueState(s.repo, issueNo(params.number), state, { reopen: true });
    return { ok: true, state };
  });

  // Done: push, then post the summary with links to the commits that reference the issue, and close.
  route('POST', '/api/issues/:space/:number/close', async ({ user, params, body }) => {
    const s = requestSpace(user, params.space, true);
    const n = issueNo(params.number);
    const summary = requiredText(stripMarkers(String(body.summary || '')), 'summary', 50000);
    await s.syncNow();
    if (s.sync.error) fail(502, `Could not push the changes first: ${s.sync.error}`);
    const commits = await s.commitsFor(n);
    const list = commits.map(c => `- [\`${c.sha.slice(0, 7)}\`](${repoUrl(s.repo, `commit/${c.sha}`)}) ${c.subject}`).join('\n');
    const r = await commentOnIssue(s.repo, n, linkify(config, s, summary) + (list ? `\n\n**Changes**\n${list}` : '') + footerFor(user));
    await setIssueState(s.repo, n, null, { close: true });
    return { ok: true, url: r.url, commits: commits.length };
  });
}
