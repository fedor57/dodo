// Several people on one server: what belongs to one can't be reached by another, through any route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initSpace, commitAll } from '../scripts/init-space.ts';
import { Assistants } from '../server/assistants.ts';
import { createRouter } from '../server/api/router.ts';
import { userFor } from '../server/identity.ts';
import { Google } from '../server/google.ts';
import { Reminders } from '../server/reminders.ts';
import { personFooter } from '../server/requests.ts';
import { Space } from '../server/store.ts';
import type { App, User } from '../server/types.ts';
import type { Issue, IssueDetail, StateResponse } from '../shared/types.ts';

const ROUTES = path.join(import.meta.dirname, '../server/api/routes');
const router = createRouter();
for (const f of fs.readdirSync(ROUTES)) for (const [name, add] of Object.entries(await import(path.join(ROUTES, f)) as Record<string, (r: unknown) => void>)) if (name.endsWith('Routes')) add(router);

const ALEX = 'alex@example.com', SAM = 'sam@example.com', PAT = 'pat@example.com';
const FIRE = 'https://api.anthropic.com/v1/claude_code/routines/trig_sekret/fire';
// Everything of Alex's that Sam must never see has this in it.
const SECRET = /sekret/i;

async function server(t: { after: (f: () => void) => void }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-tenants-'));
  const make = async (id: string, name: string, repo: string, owner: string, more = '') => {
    const dir = path.join(tmp, id);
    initSpace(dir, { name, owner });
    if (more) fs.appendFileSync(path.join(dir, 'space.yaml'), more);
    fs.mkdirSync(path.join(dir, 'inbox'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'inbox/first.yaml'), `title: ${name} task\n`);
    commitAll(dir, 'init');
    const s = await new Space({ id, path: dir, repo }, { tokenFor: async r => `token-for-${r}` }).load();
    s.sync.lastPull = Date.now(); // no remote here
    s.syncNow = async () => {};
    return s;
  };
  const priv = await make('alex', 'Sekret', 'me/sekret-repo', ALEX), home = await make('home', 'Home', 'me/home', ALEX), sams = await make('sam', 'Sam', 'sam/own', SAM);
  home.data.space.members.push({ email: SAM, name: 'Sam', role: 'owner' });
  // Alex and Sam each wrote a request in the shared Space; one more in Alex's own.
  const issue = (repo: string, number: number, title: string, email: string) => ({
    number, title, body: title + personFooter({ email, name: 'x' }), state: 'open', labels: [{ name: 'new' }], comments: 0, user: { login: 'bot' },
    created_at: '2026-12-23T10:00:00Z', updated_at: '2026-12-23T10:00:00Z', html_url: `https://github.com/${repo}/issues/${number}`,
  });
  const issues: Record<string, ReturnType<typeof issue>[]> = { 'me/home': [issue('me/home', 1, 'Sekret gift', ALEX), issue('me/home', 2, 'Milk', SAM)], 'me/sekret-repo': [issue('me/sekret-repo', 1, 'Sekret plan', ALEX)], 'sam/own': [] };
  const asked: string[] = [];
  const real = globalThis.fetch, env = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = 'test';
  globalThis.fetch = async (input, init) => {
    const u = new URL(String(input)), method = init?.method || 'GET';
    asked.push(`${method} ${u.href}`);
    if (u.pathname === '/user') return Response.json({ login: 'bot' });
    const m = /^\/repos\/([^/]+\/[^/]+)\/(issues|labels)(?:\/(\d+))?(\/comments)?$/.exec(u.pathname);
    if (!m) return Response.json({ message: 'unexpected' }, { status: 500 });
    if (m[2] === 'labels') return Response.json(['new', 'in-progress', 'needs-you'].map(name => ({ name })));
    if (!m[3]) return Response.json(u.searchParams.get('state') === 'closed' ? [] : issues[m[1]!]);
    if (m[4]) return Response.json([]);
    return Response.json(issues[m[1]!]!.find(i => i.number === Number(m[3])) ?? {});
  };
  t.after(() => { globalThis.fetch = real; if (env === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = env; });

  const tokens = path.join(tmp, 'google.json');
  fs.writeFileSync(tokens, JSON.stringify({ accounts: { 'sekret@gmail.example': { refresh_token: 'sekret', scope: 'https://www.googleapis.com/auth/tasks', connected: '', owner: ALEX } } }));
  const assistants = new Assistants(path.join(tmp, 'assistants.json'), { fetch: async () => Response.json({ claude_code_session_url: 'https://claude.ai/code/sekret' }) });
  assistants.of(ALEX).connect(FIRE, 'sk-ant-sekret-0123456789');
  const spaces = [priv, home, sams];
  const app = {
    config: { spaces: [], auth: { mode: 'dev' }, calendars: [{ space: 'alex', id: 'sekret-cal', url: 'https://sekret' }, { space: 'home', id: 'family', url: 'https://sekret-ical' }] },
    spaces, assistants, google: new Google(tokens, path.join(tmp, 'client.json')),
    reminders: new Reminders({ spaces, stateFile: path.join(tmp, 'reminders.json'), baseUrl: '', connected: async () => [ALEX, PAT], tasksOf: async () => null }),
  } as unknown as App;
  const as = (email: string, client: string | null = null) => userFor(app, { email, client })!;
  const call = async <T>(u: User, method: string, url: string, body = {}): Promise<T> => { const x = new URL(url, 'http://x'); return await router.dispatch(u, method, x.pathname, Object.fromEntries(x.searchParams), body) as T; };
  return { app, as, call, asked, home, issues };
}

test('tenants: a user holds nothing of another person', async t => {
  const { as } = await server(t);
  // Every value that can be reached from the object, private fields of classes in TypeScript's sense included.
  const reach = (root: unknown): string[] => {
    const seen = new Set<unknown>(), out: string[] = [], todo = [root];
    while (todo.length) {
      const x = todo.pop();
      if (typeof x === 'string') out.push(x);
      if (typeof x !== 'object' || x === null || seen.has(x)) continue;
      seen.add(x);
      if (x instanceof Map) todo.push(...x.keys(), ...x.values());
      else if (x instanceof Set) todo.push(...x);
      else todo.push(...Object.keys(x), ...Object.values(x));
    }
    return out;
  };
  assert.ok(reach(as(ALEX)).some(s => SECRET.test(s))); // the walk finds them where they belong
  assert.deepEqual(reach(as(SAM)).filter(s => SECRET.test(s)), []);
  assert.deepEqual(as(SAM).visible.map(v => v.s.id), ['home', 'sam']);
  assert.equal(as(PAT), null);
});

test('tenants: no route shows, changes or asks GitHub for another person\'s things', async t => {
  const { as, call, asked, issues } = await server(t);
  const before = JSON.stringify(issues);
  for (const client of [null, 'Claude']) {
    const sam = as(SAM, client);
    const tries: [string, string, object?][] = [
      ['GET', '/api/me'], ['GET', '/api/spaces'], ['GET', '/api/state'], ['GET', '/api/state?space=alex'], ['GET', '/api/due?to=2030-01-01'], ['GET', '/api/issues'], ['GET', '/api/issues?done=1'], ['GET', '/api/issues?space=alex'],
      ['GET', '/api/tasks/alex/inbox%2Ffirst'], ['GET', '/api/tasks/alex/inbox%2Ffirst/history'], ['POST', '/api/tasks', { space: 'alex', title: 'x' }], ['PATCH', '/api/tasks/alex/inbox%2Ffirst', { title: 'x' }],
      ['POST', '/api/capture', { space: 'alex', text: 'x' }], ['GET', '/api/issues/alex/1'], ['POST', '/api/issues/alex/1/comments', { text: 'x' }],
      // Alex's request in the Space they share
      ['GET', '/api/issues/home/1'], ['GET', '/api/issues/home/1?peek=1'], ['POST', '/api/issues/home/1/comments', { text: 'x' }], ['POST', '/api/issues/home/1/state', { state: 'needs-you' }], ['POST', '/api/issues/home/1/close', { summary: 'x' }],
      ['GET', '/api/assistant'], ['POST', '/api/assistant/wake', { space: 'home', number: 1 }], ['GET', '/api/connections'], ['GET', '/api/connections/calendars'], ['GET', '/api/reminders/unlinked'],
    ];
    for (const [method, url, body] of tries) {
      const out = await call(sam, method, url, body).then(x => JSON.stringify(x), e => String((e as Error).message));
      assert.doesNotMatch(out, SECRET, `${method} ${url}`);
      if (/^\/api\/(tasks|issues|capture)/.test(url) && /alex|home\/1/.test(url + JSON.stringify(body)) && !url.includes('?space')) assert.match(out, /^No /, `${method} ${url}`);
    }
  }
  assert.deepEqual(asked.filter(a => SECRET.test(a)), []);
  assert.deepEqual(asked.filter(a => !a.startsWith('GET')), []);
  assert.equal(JSON.stringify(issues), before);
});

test('tenants: in a shared Space each sees and processes only their own requests', async t => {
  const { as, call } = await server(t);
  const list = async (email: string, client: string | null) => (await call<Issue[]>(as(email, client), 'GET', '/api/issues')).map(i => `${i.space}/${i.number}`).sort();
  assert.deepEqual([await list(ALEX, 'Claude'), await list(ALEX, null)], [['alex/1', 'home/1'], ['alex/1', 'home/1']]);
  assert.deepEqual([await list(SAM, 'Claude'), await list(SAM, null)], [['home/2'], ['home/2']]);
  assert.equal((await call<IssueDetail>(as(SAM), 'GET', '/api/issues/home/2')).messages[0]?.trusted, true);
  // Who gets reminders: only people Sam shares a Space with.
  const state = await call<StateResponse>(as(SAM), 'GET', '/api/state');
  assert.deepEqual('reminders' in state ? Object.keys(state.reminders.people) : null, [ALEX]);
});

test('tenants: losing the membership closes the door at the next request', async t => {
  const { as, call, home } = await server(t);
  assert.ok(await call(as(SAM), 'GET', '/api/tasks/home/inbox%2Ffirst'));
  home.data.space.members = home.data.space.members.filter(m => m.email !== SAM);
  await assert.rejects(call(as(SAM), 'GET', '/api/tasks/home/inbox%2Ffirst'), /No such space/);
});

test('tenants: API code gets a user, never the whole server', () => {
  const dirs = [ROUTES, path.dirname(ROUTES)];
  for (const d of dirs) for (const f of fs.readdirSync(d).filter(f => f.endsWith('.ts'))) {
    const src = fs.readFileSync(path.join(d, f), 'utf8');
    assert.doesNotMatch(src, /import [^;]*\bApp\b[^;]*types\.ts/, f);
    assert.doesNotMatch(src, /^import (?!type)[^;]*from '[./]+\/(github|google|reminders|calendar|config|store|oauth)\.ts'/m, f);
  }
});
