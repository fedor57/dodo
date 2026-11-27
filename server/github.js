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

const STATES = ['new', 'in-progress', 'needs-you'];

export async function createIssue(repo, { title, body, labels = ['new'] }) {
  const i = await gh(repo, 'POST', `/repos/${repo}/issues`, { title, body, labels });
  return { number: i.number, title: i.title, url: i.html_url };
}

let issueCache = new Map(); // repo -> {at, list}
export async function listIssues(repo, maxAge = 30000) {
  const c = issueCache.get(repo);
  if (c && Date.now() - c.at < maxAge) return c.list;
  const items = await gh(repo, 'GET', `/repos/${repo}/issues?state=open&per_page=50`);
  const list = items.filter(i => !i.pull_request).map(i => ({
    number: i.number, title: i.title, url: i.html_url, createdAt: i.created_at, updatedAt: i.updated_at,
    state: STATES.find(s => i.labels.some(l => l.name === s)) || 'open', comments: i.comments,
  }));
  issueCache.set(repo, { at: Date.now(), list });
  return list;
}

export function forgetIssues(repo) { issueCache.delete(repo); }
