// GitHub access as the bot: a GitHub App (preferred; short-lived installation tokens)
// or a plain token from the environment. Never the owner's personal token in a repo.
//   GITHUB_APP_ID + GITHUB_APP_PRIVATE_KEY_PATH  -> installation tokens per repo
//   GITHUB_TOKEN                                 -> fallback (bot account / fine-grained PAT)
import crypto from 'node:crypto';
import fs from 'node:fs';

const API = 'https://api.github.com';
const cache = new Map(); // repo -> {token, exp}

function appJwt() {
  const key = fs.readFileSync(process.env.GITHUB_APP_PRIVATE_KEY_PATH, 'utf8');
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iat: now - 60, exp: now + 540, iss: process.env.GITHUB_APP_ID });
  return head + '.' + crypto.sign('RSA-SHA256', Buffer.from(head), key).toString('base64url');
}

export function githubConfigured() {
  return !!(process.env.GITHUB_TOKEN || (process.env.GITHUB_APP_ID && process.env.GITHUB_APP_PRIVATE_KEY_PATH));
}

export async function tokenFor(repo) {
  if (!(process.env.GITHUB_APP_ID && process.env.GITHUB_APP_PRIVATE_KEY_PATH)) return process.env.GITHUB_TOKEN || null;
  const c = cache.get(repo);
  if (c && c.exp > Date.now() + 60000) return c.token;
  const jwt = appJwt();
  const h = { authorization: `Bearer ${jwt}`, accept: 'application/vnd.github+json' };
  const inst = await (await fetch(`${API}/repos/${repo}/installation`, { headers: h })).json();
  if (!inst.id) throw new Error(`GitHub App is not installed on ${repo}`);
  const tok = await (await fetch(`${API}/app/installations/${inst.id}/access_tokens`, { method: 'POST', headers: h })).json();
  cache.set(repo, { token: tok.token, exp: Date.parse(tok.expires_at) });
  return tok.token;
}

async function gh(repo, method, url, body) {
  const token = await tokenFor(repo);
  if (!token) throw Object.assign(new Error('GitHub is not configured (set GITHUB_TOKEN or GITHUB_APP_ID + GITHUB_APP_PRIVATE_KEY_PATH)'), { status: 503 });
  const res = await fetch(API + url, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`GitHub ${res.status}: ${json.message || res.statusText}`), { status: 502 });
  return json;
}

export const STATES = ['new', 'in-progress', 'needs-you'];
const LABELS = { 'new': ['0e8a16', 'Just captured, not yet seen by the secretary'], 'in-progress': ['fbca04', 'The secretary is working on it'], 'needs-you': ['d93f0b', 'The secretary asked a question and waits for an answer'] };

// The login the bot posts as: "<app-slug>[bot]" for a GitHub App, the account's login for a token.
let botLogin = null;
export async function botIdentity(repo) {
  if (botLogin) return botLogin;
  if (process.env.GITHUB_APP_ID && process.env.GITHUB_APP_PRIVATE_KEY_PATH) {
    const res = await fetch(`${API}/app`, { headers: { authorization: `Bearer ${appJwt()}`, accept: 'application/vnd.github+json' } });
    const app = await res.json();
    if (!app.slug) throw new Error(`GitHub /app: ${app.message || res.status}`);
    botLogin = `${app.slug}[bot]`;
  } else botLogin = (await gh(repo, 'GET', '/user')).login;
  return botLogin;
}

export async function createIssue(repo, { title, body, labels = ['new'] }) {
  const i = await gh(repo, 'POST', `/repos/${repo}/issues`, { title, body, labels });
  const item = shape(i);
  // GitHub's issue list lags a moment behind a create: put the new issue in the cached list now.
  patchIssue(repo, item.number, () => item);
  return { number: i.number, title: i.title, url: i.html_url, state: item.state, createdAt: item.createdAt, updatedAt: item.updatedAt };
}

const shape = i => ({
  number: i.number, title: i.title, url: i.html_url, createdAt: i.created_at, updatedAt: i.updated_at,
  state: STATES.find(s => i.labels.some(l => (l.name || l) === s)) || 'open', comments: i.comments,
});

// Open issues per repo. Re-checked at most every maxAge with a conditional request (ETag): an
// unchanged list costs GitHub a 304, which doesn't count against the rate limit.
// GitHub's list lags a few seconds behind writes, so our own writes are kept as an overlay for
// HOLD and merged into whatever GitHub returns: a new request shows up at once, a closed one goes.
const issueCache = new Map(); // repo -> {at, list, etag}
const overlay = new Map();    // repo -> Map(number -> {item | null (closed), until})
const HOLD = 60000;
export async function listIssues(repo, maxAge = 10000) {
  return withOverlay(repo, await fetchIssues(repo, maxAge));
}

function withOverlay(repo, list) {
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

function patchIssue(repo, number, fn) {
  const o = overlay.get(repo) || new Map();
  overlay.set(repo, o);
  const base = o.get(number)?.item || issueCache.get(repo)?.list.find(i => i.number === number) || null;
  o.set(number, { item: fn(base), until: Date.now() + HOLD });
}

async function fetchIssues(repo, maxAge) {
  const c = issueCache.get(repo);
  if (c && Date.now() - c.at < maxAge) return c.list;
  const token = await tokenFor(repo);
  if (!token) throw Object.assign(new Error('GitHub is not configured'), { status: 503 });
  const res = await fetch(`${API}/repos/${repo}/issues?state=open&per_page=50`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', ...(c?.etag ? { 'if-none-match': c.etag } : {}) },
  });
  if (res.status === 304 && c) { c.at = Date.now(); return c.list; }
  const items = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`GitHub ${res.status}: ${items.message || res.statusText}`), { status: 502 });
  const list = items.filter(i => !i.pull_request).map(shape);
  issueCache.set(repo, { at: Date.now(), list, etag: res.headers.get('etag') });
  return list;
}

export function forgetIssues(repo) { issueCache.delete(repo); commentCache.delete(repo); overlay.delete(repo); }

// One issue with all its comments, raw (attribution happens in the server, which knows the members).
export async function getIssue(repo, number) {
  const i = await gh(repo, 'GET', `/repos/${repo}/issues/${number}`);
  if (i.pull_request) throw Object.assign(new Error(`#${number} is a pull request`), { status: 404 });
  const comments = [];
  for (let page = 1; ; page++) {
    const batch = await gh(repo, 'GET', `/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`);
    comments.push(...batch);
    if (batch.length < 100) break;
  }
  const post = x => ({ login: x.user?.login, type: x.user?.type, body: x.body || '', at: x.created_at, url: x.html_url });
  return {
    number: i.number, title: i.title, url: i.html_url, open: i.state === 'open', createdAt: i.created_at, updatedAt: i.updated_at,
    state: i.state === 'open' ? STATES.find(s => i.labels.some(l => l.name === s)) || 'open' : 'closed',
    post: post(i), comments: comments.map(post),
  };
}

// Last comments of an issue, cached by its updatedAt (for "was it answered?" in the list).
const commentCache = new Map(); // repo -> Map(number -> {updatedAt, comments})
export async function recentComments(repo, number, updatedAt) {
  const m = commentCache.get(repo) || new Map();
  commentCache.set(repo, m);
  const c = m.get(number);
  if (c && c.updatedAt === updatedAt) return c.comments;
  const i = await getIssue(repo, number);
  m.set(number, { updatedAt, comments: i.comments });
  return i.comments;
}

export async function commentOnIssue(repo, number, body) {
  const c = await gh(repo, 'POST', `/repos/${repo}/issues/${number}/comments`, { body });
  const post = { login: c.user?.login, type: c.user?.type, body: c.body || body, at: c.created_at, url: c.html_url };
  const updatedAt = c.updated_at || c.created_at;
  // The thread's last comment decides whose turn it is; record ours right away.
  const m = commentCache.get(repo) || new Map();
  commentCache.set(repo, m);
  const known = m.get(number);
  m.set(number, { updatedAt, comments: [...(known?.comments || []), post] });
  patchIssue(repo, number, i => i && { ...i, updatedAt, comments: (i.comments || 0) + 1 });
  return { url: c.html_url };
}

const labelsReady = new Set();
async function ensureLabels(repo) {
  if (labelsReady.has(repo)) return;
  const have = new Set((await gh(repo, 'GET', `/repos/${repo}/labels?per_page=100`)).map(l => l.name));
  for (const [name, [color, description]] of Object.entries(LABELS)) {
    if (!have.has(name)) await gh(repo, 'POST', `/repos/${repo}/labels`, { name, color, description });
  }
  labelsReady.add(repo);
}

// Lifecycle: exactly one of the state labels (or none, for state null), the issue open or closed.
export async function setIssueState(repo, number, state, { close = false, reopen = false } = {}) {
  if (state && !STATES.includes(state)) throw Object.assign(new Error(`state must be one of ${STATES.join(', ')}`), { status: 400 });
  await ensureLabels(repo);
  const i = await gh(repo, 'GET', `/repos/${repo}/issues/${number}`);
  const labels = i.labels.map(l => l.name).filter(n => !STATES.includes(n));
  if (state) labels.push(state);
  const r = await gh(repo, 'PATCH', `/repos/${repo}/issues/${number}`, { labels, ...(close ? { state: 'closed', state_reason: 'completed' } : reopen ? { state: 'open' } : {}) });
  const item = shape(r);
  patchIssue(repo, number, () => (close ? null : item));
  const m = commentCache.get(repo)?.get(number);
  if (m) m.updatedAt = item.updatedAt; // label changes move updatedAt; the comments are still right
}
