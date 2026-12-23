// GitHub access as the bot: a GitHub App (preferred; short-lived installation tokens)
// or a plain token from the environment. Never the owner's personal token in a repo.
// Each Space holds its own IssueRepo (store.ts): it knows one repo, asks for tokens that open only
// that repo, and keeps what it read to itself.
//   GITHUB_APP_ID + GITHUB_APP_PRIVATE_KEY_PATH  -> installation tokens per repo
//   GITHUB_TOKEN                                 -> fallback (bot account / fine-grained PAT)
import crypto from 'node:crypto';
import fs from 'node:fs';
import { ISSUE_LABELS } from '../shared/types.ts';
import type { Issue, IssueLabel, IssueState } from '../shared/types.ts';
import type { Post } from './requests.ts';
import { issueLabel, isIssueLabel } from './requests.ts';
import { fail } from './errors.ts';

// The fields of GitHub's REST responses read here (cast once where a response is read).
interface GhUser { login?: string; type?: string }
interface GhLabel { name?: string }
interface GhIssue {
  number: number; title: string; html_url: string; state: string; created_at: string; updated_at: string;
  labels: GhLabel[]; comments: number; pull_request?: unknown; user?: GhUser | null; body?: string | null;
}
interface GhComment { id: number; user?: GhUser | null; body?: string | null; created_at: string; updated_at?: string; html_url: string }
interface GhError { message?: string }

/** An issue as the lists keep it: the API's Issue without the Space and whose turn it is, and the
 * first post, which says whose request it is (requests.ts). */
export type IssueItem = Pick<Issue, 'number' | 'title' | 'url' | 'createdAt' | 'updatedAt' | 'state' | 'comments'> & { post: Post };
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
  const tokRes = await fetch(`${API}/app/installations/${inst.id}/access_tokens`, { // for this repo only, whatever else the App is installed on
    method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ repositories: [repo.slice(repo.indexOf('/') + 1)] }),
  });
  const tok = await tokRes.json() as { token?: string; expires_at?: string; message?: string };
  // Not cached unless GitHub gave a token: a failure reports GitHub's own error, not "not configured".
  if (!tokRes.ok || !tok.token || !tok.expires_at) throw new Error(`GitHub App token for ${repo} failed: ${tokRes.status} ${tok.message || ''}`.trim());
  cache.set(repo, { token: tok.token, exp: Date.parse(tok.expires_at) });
  return tok.token;
}

const LABELS: Record<IssueLabel, [string, string]> = { 'new': ['0e8a16', 'Just captured, not yet seen by the secretary'], 'in-progress': ['fbca04', 'The secretary is working on it'], 'needs-you': ['d93f0b', 'The secretary asked a question and waits for an answer'] };
const postOf = (x: GhIssue | GhComment): Post => ({ login: x.user?.login, type: x.user?.type, body: x.body || '', at: x.created_at, url: x.html_url });
const shape = (i: GhIssue): IssueItem => ({
  number: i.number, title: i.title, url: i.html_url, createdAt: i.created_at, updatedAt: i.updated_at,
  state: i.state === 'closed' ? 'closed' : ISSUE_LABELS.find(s => i.labels.some(l => (l.name || l) === s)) || 'open', comments: i.comments, post: postOf(i),
});
type Listing = 'open' | 'closed';
const HOLD = 60000;

/** The issues of one repo, as the bot. */
export class IssueRepo {
  readonly repo: string;
  constructor(repo: string) { this.repo = repo; }

  // T: the shape of the response (GitHub's JSON, cast here once).
  private async gh<T>(method: string, url: string, body?: object): Promise<T> {
    const token = await tokenFor(this.repo);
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

  // The login the bot posts as: "<app-slug>[bot]" for a GitHub App, the account's login for a token.
  // With GITHUB_TOKEN it is whoever the token belongs to.
  private botLogin: string | null = null;
  async botIdentity(): Promise<string> {
    if (this.botLogin) return this.botLogin;
    let botLogin: string;
    if (process.env.GITHUB_APP_ID && process.env.GITHUB_APP_PRIVATE_KEY_PATH) {
      const res = await fetch(`${API}/app`, { headers: { authorization: `Bearer ${appJwt()}`, accept: 'application/vnd.github+json' } });
      const app = await res.json() as { slug?: string; message?: string };
      if (!app.slug) throw new Error(`GitHub /app: ${app.message || res.status}`);
      botLogin = `${app.slug}[bot]`;
    } else botLogin = (await this.gh<{ login: string }>('GET', '/user')).login;
    this.botLogin = botLogin;
    return botLogin;
  }

  async create({ title, body, labels = ['new'] }: { title: string; body: string; labels?: string[] }): Promise<Omit<IssueItem, 'comments' | 'post'>> {
    const i = await this.gh<GhIssue>('POST', `/repos/${this.repo}/issues`, { title, body, labels });
    const item = shape(i);
    // GitHub's issue list lags a moment behind a create: put the new issue in the cached list now.
    this.patch(item.number, () => item);
    return { number: i.number, title: i.title, url: i.html_url, state: item.state, createdAt: item.createdAt, updatedAt: item.updatedAt };
  }

  // Open issues, and the last closed ones, per repo. Re-checked at most every maxAge with a conditional request (ETag): an
  // unchanged list costs GitHub a 304, which doesn't count against the rate limit.
  // GitHub's list lags a few seconds behind writes, so our own writes are kept as an overlay for
  // HOLD and merged into whatever GitHub returns: a new request shows up at once, a closed one moves.
  private lists: Partial<Record<Listing, { at: number; list: IssueItem[]; etag: string | null }>> = {};
  private overlay = new Map<number, { item: IssueItem; until: number }>();
  async list(maxAge = 10000): Promise<IssueItem[]> {
    return this.withOverlay(await this.fetchList(maxAge, 'open'), 'open').sort((a, b) => b.number - a.number);
  }
  /** The last closed issues, the latest first. */
  async listClosed(maxAge = 10000): Promise<IssueItem[]> {
    return this.withOverlay(await this.fetchList(maxAge, 'closed'), 'closed').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private withOverlay(list: IssueItem[], which: Listing): IssueItem[] {
    const o = this.overlay;
    const now = Date.now();
    let out = [...list];
    for (const [n, x] of o) {
      if (x.until < now) { o.delete(n); continue; }
      out = out.filter(i => i.number !== n);
      if ((x.item.state === 'closed') === (which === 'closed')) out = [x.item, ...out];
    }
    return out;
  }

  private patch(number: number, fn: (base: IssueItem | null) => IssueItem | null): void {
    const item = fn(this.known(number));
    if (item) this.overlay.set(number, { item, until: Date.now() + HOLD });
  }

  private async fetchList(maxAge: number, which: Listing): Promise<IssueItem[]> {
    const c = this.lists[which];
    if (c && Date.now() - c.at < maxAge) return c.list;
    const token = await tokenFor(this.repo);
    if (!token) fail(503, 'GitHub is not configured');
    const res = await fetch(`${API}/repos/${this.repo}/issues?${which === 'open' ? 'state=open&per_page=50' : 'state=closed&sort=updated&direction=desc&per_page=20'}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', ...(c?.etag ? { 'if-none-match': c.etag } : {}) },
    });
    if (res.status === 304 && c) { c.at = Date.now(); return c.list; }
    const items: unknown = await res.json().catch(() => ({}));
    if (!res.ok) fail(502, `GitHub ${res.status}: ${(items as GhError).message || res.statusText}`);
    const list = (items as GhIssue[]).filter(i => !i.pull_request).map(shape);
    this.lists[which] = { at: Date.now(), list, etag: res.headers.get('etag') };
    return list;
  }

  private known(number: number): IssueItem | null {
    const listed = (which: Listing) => this.lists[which]?.list.find(i => i.number === number);
    return this.overlay.get(number)?.item || listed('open') || listed('closed') || null;
  }
  /** The issue's first post, from what was read before when possible (its author never changes). */
  private firsts = new Map<number, Post>();
  async firstPost(number: number): Promise<Post> {
    const post = this.known(number)?.post ?? this.firsts.get(number) ?? (await this.get(number)).post;
    this.firsts.set(number, post);
    return post;
  }

  // One issue with all its comments, raw (attribution happens in the server, which knows the members).
  async get(number: number): Promise<RawIssue> {
    const i = await this.gh<GhIssue>('GET', `/repos/${this.repo}/issues/${number}`);
    if (i.pull_request) fail(404, `#${number} is a pull request`);
    const comments: GhComment[] = [];
    for (let page = 1; ; page++) {
      const batch = await this.gh<GhComment[]>('GET', `/repos/${this.repo}/issues/${number}/comments?per_page=100&page=${page}`);
      comments.push(...batch);
      if (batch.length < 100) break;
    }
    return {
      number: i.number, title: i.title, url: i.html_url, open: i.state === 'open', createdAt: i.created_at, updatedAt: i.updated_at,
      state: i.state === 'open' ? ISSUE_LABELS.find(s => i.labels.some(l => l.name === s)) || 'open' : 'closed',
      post: postOf(i), comments: comments.map(postOf),
    };
  }

  // Last comments of an issue, cached by its updatedAt (for "was it answered?" in the list).
  private threads = new Map<number, { updatedAt: string; comments: Post[] }>();
  async recentComments(number: number, updatedAt: string): Promise<Post[]> {
    const c = this.threads.get(number);
    if (c && c.updatedAt === updatedAt) return c.comments;
    const i = await this.get(number);
    this.threads.set(number, { updatedAt, comments: i.comments });
    return i.comments;
  }

  async comment(number: number, body: string): Promise<{ id: number; url: string }> {
    const c = await this.gh<GhComment>('POST', `/repos/${this.repo}/issues/${number}/comments`, { body });
    const post: Post = { login: c.user?.login, type: c.user?.type, body: c.body || body, at: c.created_at, url: c.html_url };
    const updatedAt = c.updated_at || c.created_at;
    // The thread's last comment decides whose turn it is; record ours right away.
    const known = this.threads.get(number);
    this.threads.set(number, { updatedAt, comments: [...(known?.comments || []), post] });
    this.patch(number, i => i && { ...i, updatedAt, comments: (i.comments || 0) + 1 });
    return { id: c.id, url: c.html_url };
  }

  /** Change the text of one of the bot's comments. */
  async editComment(number: number, id: number, body: string): Promise<void> {
    const c = await this.gh<GhComment>('PATCH', `/repos/${this.repo}/issues/comments/${id}`, { body });
    const post = this.threads.get(number)?.comments.find(p => p.url === c.html_url);
    if (post) post.body = c.body || body;
  }

  private labelsReady = false;
  private async ensureLabels(): Promise<void> {
    if (this.labelsReady) return;
    const have = new Set((await this.gh<GhLabel[]>('GET', `/repos/${this.repo}/labels?per_page=100`)).map(l => l.name));
    for (const [name, [color, description]] of Object.entries(LABELS)) {
      if (!have.has(name)) await this.gh('POST', `/repos/${this.repo}/labels`, { name, color, description });
    }
    this.labelsReady = true;
  }

  /** Reopen the issue as new when it is closed (a person replied to a finished request). */
  async reopenIfClosed(number: number): Promise<boolean> {
    const i = await this.gh<GhIssue>('GET', `/repos/${this.repo}/issues/${number}`);
    if (i.state !== 'closed') return false;
    await this.setState(number, 'new', { reopen: true });
    return true;
  }

  // Lifecycle: exactly one of the state labels (or none, for state null), the issue open or closed.
  // state is checked here (callers may pass what a client sent).
  async setState(number: number, state: string | null, { close = false, reopen = false } = {}): Promise<void> {
    if (state) issueLabel(state);
    await this.ensureLabels();
    const i = await this.gh<GhIssue>('GET', `/repos/${this.repo}/issues/${number}`);
    const labels = i.labels.map(l => l.name).filter(n => !isIssueLabel(n));
    if (state) labels.push(state);
    const r = await this.gh<GhIssue>('PATCH', `/repos/${this.repo}/issues/${number}`, { labels, ...(close ? { state: 'closed', state_reason: 'completed' } : reopen ? { state: 'open' } : {}) });
    const item = shape(r);
    this.patch(number, () => item);
    const m = this.threads.get(number);
    if (m) m.updatedAt = item.updatedAt; // label changes move updatedAt; the comments are still right
  }
}
