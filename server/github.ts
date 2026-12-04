// GitHub access as the bot: a GitHub App (preferred; short-lived installation tokens)
// or a plain token from the environment. Never the owner's personal token in a repo.
//   GITHUB_APP_ID + GITHUB_APP_PRIVATE_KEY_PATH  -> installation tokens per repo
//   GITHUB_TOKEN                                 -> fallback (bot account / fine-grained PAT)
import crypto from 'node:crypto';
import fs from 'node:fs';
import { ISSUE_LABELS } from '../shared/types.ts';
import type { Issue, IssueLabel, IssueState } from '../shared/types.ts';
import type { Post } from './requests.ts';
import { fail } from './errors.ts';

// The fields of GitHub's REST responses read here (cast once where a response is read).
interface GhUser { login?: string; type?: string }
interface GhLabel { name?: string }
interface GhIssue {
  number: number; title: string; html_url: string; state: string; created_at: string; updated_at: string;
  labels: GhLabel[]; comments: number; pull_request?: unknown; user?: GhUser | null; body?: string | null;
}
interface GhComment { user?: GhUser | null; body?: string | null; created_at: string; updated_at?: string; html_url: string }
interface GhError { message?: string }

/** An open issue as the list keeps it: the API's Issue without the Space and whose turn it is. */
export type IssueItem = Pick<Issue, 'number' | 'title' | 'url' | 'createdAt' | 'updatedAt' | 'state' | 'comments'>;
/** One issue with its thread, raw: attribute() in requests.ts turns the posts into messages. */
export interface RawIssue {
  number: number; title: string; url: string; open: boolean; createdAt: string; updatedAt: string;
  state: IssueState; post: Post; comments: Post[];
}

const API = 'https://api.github.com';
const cache = new Map<string, { token: string; exp: number }>(); // repo -> {token, exp}

function appJwt(): string {
  const key = fs.readFileSync(process.env.GITHUB_APP_PRIVATE_KEY_PATH!, 'utf8'); // set: callers check
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iat: now - 60, exp: now + 540, iss: process.env.GITHUB_APP_ID });
  return head + '.' + crypto.sign('RSA-SHA256', Buffer.from(head), key).toString('base64url');
}

export function githubConfigured(): boolean {
  return !!(process.env.GITHUB_TOKEN || (process.env.GITHUB_APP_ID && process.env.GITHUB_APP_PRIVATE_KEY_PATH));
}

export async function tokenFor(repo: string): Promise<string | null> {
  if (!(process.env.GITHUB_APP_ID && process.env.GITHUB_APP_PRIVATE_KEY_PATH)) return process.env.GITHUB_TOKEN || null;
  const c = cache.get(repo);
  if (c && c.exp > Date.now() + 60000) return c.token;
  const jwt = appJwt();
  const h = { authorization: `Bearer ${jwt}`, accept: 'application/vnd.github+json' };
  const instRes = await fetch(`${API}/repos/${repo}/installation`, { headers: h });
  const inst = await instRes.json() as { id?: number; message?: string };
  if (!inst.id) throw new Error(instRes.status === 404 ? `GitHub App is not installed on ${repo}` : `GitHub App installation lookup failed for ${repo}: ${instRes.status} ${inst.message || ''}`.trim());
  const tokRes = await fetch(`${API}/app/installations/${inst.id}/access_tokens`, { method: 'POST', headers: h });
  const tok = await tokRes.json() as { token?: string; expires_at?: string; message?: string };
  // Not cached unless GitHub gave a token: a failure reports GitHub's own error, not "not configured".
  if (!tokRes.ok || !tok.token || !tok.expires_at) throw new Error(`GitHub App token for ${repo} failed: ${tokRes.status} ${tok.message || ''}`.trim());
  cache.set(repo, { token: tok.token, exp: Date.parse(tok.expires_at) });
  return tok.token;
}

// T: the shape of the response (GitHub's JSON, cast here once).
async function gh<T>(repo: string, method: string, url: string, body?: object): Promise<T> {
  const token = await tokenFor(repo);
  if (!token) fail(503, 'GitHub is not configured (set GITHUB_TOKEN or GITHUB_APP_ID + GITHUB_APP_PRIVATE_KEY_PATH)');
  const res = await fetch(API + url, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json: unknown = await res.json().catch(() => ({}));
  if (!res.ok) fail(502, `GitHub ${res.status}: ${(json as GhError).message || res.statusText}`);
  return json as T;
}

export const isIssueLabel = (s: unknown): s is IssueLabel => ISSUE_LABELS.some(x => x === s);
/** A state label a client sent, checked (400 otherwise). */
export const issueLabel = (s: unknown): IssueLabel => (isIssueLabel(s) ? s : fail(400, `state must be one of ${ISSUE_LABELS.join(', ')}`));

/** Links to GitHub: a repo's issue, or any page of the repo (`commit/<sha>`, `blob/HEAD/<path>`). */
export const repoUrl = (repo: string, page: string): string => `https://github.com/${repo}/${page}`;
export const issueUrl = (repo: string, n: number): string => repoUrl(repo, `issues/${n}`);
const LABELS: Record<IssueLabel, [string, string]> = { 'new': ['0e8a16', 'Just captured, not yet seen by the secretary'], 'in-progress': ['fbca04', 'The secretary is working on it'], 'needs-you': ['d93f0b', 'The secretary asked a question and waits for an answer'] };

// The login the bot posts as: "<app-slug>[bot]" for a GitHub App, the account's login for a token.
// Known per repo: with GITHUB_TOKEN it is whoever the token belongs to.
const botLogins = new Map<string, string>();
export async function botIdentity(repo: string): Promise<string> {
  const known = botLogins.get(repo);
  if (known) return known;
  let botLogin: string;
  if (process.env.GITHUB_APP_ID && process.env.GITHUB_APP_PRIVATE_KEY_PATH) {
    const res = await fetch(`${API}/app`, { headers: { authorization: `Bearer ${appJwt()}`, accept: 'application/vnd.github+json' } });
    const app = await res.json() as { slug?: string; message?: string };
    if (!app.slug) throw new Error(`GitHub /app: ${app.message || res.status}`);
    botLogin = `${app.slug}[bot]`;
  } else botLogin = (await gh<{ login: string }>(repo, 'GET', '/user')).login;
  botLogins.set(repo, botLogin);
  return botLogin;
}

export async function createIssue(repo: string, { title, body, labels = ['new'] }: { title: string; body: string; labels?: string[] }): Promise<Omit<IssueItem, 'comments'>> {
  const i = await gh<GhIssue>(repo, 'POST', `/repos/${repo}/issues`, { title, body, labels });
  const item = shape(i);
  // GitHub's issue list lags a moment behind a create: put the new issue in the cached list now.
  patchIssue(repo, item.number, () => item);
  return { number: i.number, title: i.title, url: i.html_url, state: item.state, createdAt: item.createdAt, updatedAt: item.updatedAt };
}

const shape = (i: GhIssue): IssueItem => ({
  number: i.number, title: i.title, url: i.html_url, createdAt: i.created_at, updatedAt: i.updated_at,
  state: ISSUE_LABELS.find(s => i.labels.some(l => (l.name || l) === s)) || 'open', comments: i.comments,
});

// Open issues per repo. Re-checked at most every maxAge with a conditional request (ETag): an
// unchanged list costs GitHub a 304, which doesn't count against the rate limit.
// GitHub's list lags a few seconds behind writes, so our own writes are kept as an overlay for
// HOLD and merged into whatever GitHub returns: a new request shows up at once, a closed one goes.
const issueCache = new Map<string, { at: number; list: IssueItem[]; etag: string | null }>(); // repo -> {at, list, etag}
const overlay = new Map<string, Map<number, { item: IssueItem | null; until: number }>>();    // repo -> Map(number -> {item | null (closed), until})
const HOLD = 60000;
export async function listIssues(repo: string, maxAge = 10000): Promise<IssueItem[]> {
  return withOverlay(repo, await fetchIssues(repo, maxAge));
}

function withOverlay(repo: string, list: IssueItem[]): IssueItem[] {
  const o = overlay.get(repo);
  if (!o) return list;
  const now = Date.now();
  let out = list;
  for (const [n, x] of o) {
    if (x.until < now) { o.delete(n); continue; }
    out = out.filter(i => i.number !== n);
    if (x.item) out = [x.item, ...out];
  }
  return out.sort((a, b) => b.number - a.number);
}

function patchIssue(repo: string, number: number, fn: (base: IssueItem | null) => IssueItem | null): void {
  const o = overlay.get(repo) || new Map<number, { item: IssueItem | null; until: number }>();
  overlay.set(repo, o);
  const base = o.get(number)?.item || issueCache.get(repo)?.list.find(i => i.number === number) || null;
  o.set(number, { item: fn(base), until: Date.now() + HOLD });
}

async function fetchIssues(repo: string, maxAge: number): Promise<IssueItem[]> {
  const c = issueCache.get(repo);
  if (c && Date.now() - c.at < maxAge) return c.list;
  const token = await tokenFor(repo);
  if (!token) fail(503, 'GitHub is not configured');
  const res = await fetch(`${API}/repos/${repo}/issues?state=open&per_page=50`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', ...(c?.etag ? { 'if-none-match': c.etag } : {}) },
  });
  if (res.status === 304 && c) { c.at = Date.now(); return c.list; }
  const items: unknown = await res.json().catch(() => ({}));
  if (!res.ok) fail(502, `GitHub ${res.status}: ${(items as GhError).message || res.statusText}`);
  const list = (items as GhIssue[]).filter(i => !i.pull_request).map(shape);
  issueCache.set(repo, { at: Date.now(), list, etag: res.headers.get('etag') });
  return list;
}

export function forgetIssues(repo: string): void { issueCache.delete(repo); commentCache.delete(repo); overlay.delete(repo); }

// One issue with all its comments, raw (attribution happens in the server, which knows the members).
export async function getIssue(repo: string, number: number): Promise<RawIssue> {
  const i = await gh<GhIssue>(repo, 'GET', `/repos/${repo}/issues/${number}`);
  if (i.pull_request) fail(404, `#${number} is a pull request`);
  const comments: GhComment[] = [];
  for (let page = 1; ; page++) {
    const batch = await gh<GhComment[]>(repo, 'GET', `/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`);
    comments.push(...batch);
    if (batch.length < 100) break;
  }
  const post = (x: GhIssue | GhComment): Post => ({ login: x.user?.login, type: x.user?.type, body: x.body || '', at: x.created_at, url: x.html_url });
  return {
    number: i.number, title: i.title, url: i.html_url, open: i.state === 'open', createdAt: i.created_at, updatedAt: i.updated_at,
    state: i.state === 'open' ? ISSUE_LABELS.find(s => i.labels.some(l => l.name === s)) || 'open' : 'closed',
    post: post(i), comments: comments.map(post),
  };
}

// Last comments of an issue, cached by its updatedAt (for "was it answered?" in the list).
const commentCache = new Map<string, Map<number, { updatedAt: string; comments: Post[] }>>(); // repo -> Map(number -> {updatedAt, comments})
export async function recentComments(repo: string, number: number, updatedAt: string): Promise<Post[]> {
  const m = commentCache.get(repo) || new Map<number, { updatedAt: string; comments: Post[] }>();
  commentCache.set(repo, m);
  const c = m.get(number);
  if (c && c.updatedAt === updatedAt) return c.comments;
  const i = await getIssue(repo, number);
  m.set(number, { updatedAt, comments: i.comments });
  return i.comments;
}

export async function commentOnIssue(repo: string, number: number, body: string): Promise<{ url: string }> {
  const c = await gh<GhComment>(repo, 'POST', `/repos/${repo}/issues/${number}/comments`, { body });
  const post: Post = { login: c.user?.login, type: c.user?.type, body: c.body || body, at: c.created_at, url: c.html_url };
  const updatedAt = c.updated_at || c.created_at;
  // The thread's last comment decides whose turn it is; record ours right away.
  const m = commentCache.get(repo) || new Map<number, { updatedAt: string; comments: Post[] }>();
  commentCache.set(repo, m);
  const known = m.get(number);
  m.set(number, { updatedAt, comments: [...(known?.comments || []), post] });
  patchIssue(repo, number, i => i && { ...i, updatedAt, comments: (i.comments || 0) + 1 });
  return { url: c.html_url };
}

const labelsReady = new Set<string>();
async function ensureLabels(repo: string): Promise<void> {
  if (labelsReady.has(repo)) return;
  const have = new Set((await gh<GhLabel[]>(repo, 'GET', `/repos/${repo}/labels?per_page=100`)).map(l => l.name));
  for (const [name, [color, description]] of Object.entries(LABELS)) {
    if (!have.has(name)) await gh(repo, 'POST', `/repos/${repo}/labels`, { name, color, description });
  }
  labelsReady.add(repo);
}

// Lifecycle: exactly one of the state labels (or none, for state null), the issue open or closed.
// state is checked here (callers may pass what a client sent).
export async function setIssueState(repo: string, number: number, state: string | null, { close = false, reopen = false } = {}): Promise<void> {
  if (state) issueLabel(state);
  await ensureLabels(repo);
  const i = await gh<GhIssue>(repo, 'GET', `/repos/${repo}/issues/${number}`);
  const labels = i.labels.map(l => l.name).filter(n => !isIssueLabel(n));
  if (state) labels.push(state);
  const r = await gh<GhIssue>(repo, 'PATCH', `/repos/${repo}/issues/${number}`, { labels, ...(close ? { state: 'closed', state_reason: 'completed' } : reopen ? { state: 'open' } : {}) });
  const item = shape(r);
  patchIssue(repo, number, () => (close ? null : item));
  const m = commentCache.get(repo)?.get(number);
  if (m) m.updatedAt = item.updatedAt; // label changes move updatedAt; the comments are still right
}
