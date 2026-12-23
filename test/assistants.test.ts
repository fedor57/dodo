// Waking people's assistants, and the request routes around it, against a fake GitHub and Claude.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Assistants } from '../server/assistants.ts';
import { IssueRepo } from '../server/github.ts';
import { createRouter } from '../server/api/router.ts';
import { issueRoutes } from '../server/api/routes/issues.ts';
import { assistantRoutes } from '../server/api/routes/assistant.ts';
import { stepDone, stepOf } from '../mcp/steps.ts';
import type { AssistantOptions } from '../server/assistants.ts';
import type { Body, User } from '../server/types.ts';
import type { Issue, IssueDetail } from '../shared/types.ts';

const URL_ = 'https://api.anthropic.com/v1/claude_code/routines/trig_test/fire';
const TOKEN = 'sk-ant-test-0123456789abcdef';
const SESSION = 'https://claude.ai/code/session_1';
const ME = 'alex@example.com';
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await wait(5); assert.ok(ok(), 'timed out'); };

function setup(opts: AssistantOptions = {}, status = 200) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-assistants-')), 'assistants.json');
  const calls: { url: string; auth: string | null }[] = [];
  const fake: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
    return Response.json({ claude_code_session_url: SESSION }, { status });
  };
  const all = new Assistants(file, { fetch: fake, delay: 20, grace: 20, giveUp: 5000, ...opts }), a = all.of(ME);
  a.connect(URL_, TOKEN);
  return { all, a, calls, file };
}

test('assistants: only Claude fire URLs; the token stays in a private file', () => {
  const { a, file } = setup();
  for (const bad of ['http://api.anthropic.com/v1/claude_code/routines/t/fire', 'https://evil.example/v1/claude_code/routines/t/fire', URL_ + '/../x', `https://api.anthropic.com@evil.example/fire`, '']) assert.throws(() => a.connect(bad, TOKEN), /fire URL/);
  assert.throws(() => a.connect(URL_, 'x\r\ny: z'), /token/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(a.info()).includes(TOKEN));
  assert.equal(new Assistants(file).of('Alex@Example.com').info().connected, true); // read back; emails in any case
  a.disconnect();
  assert.equal(new Assistants(file).of(ME).info().connected, false);
});

test('assistants: two at once are one start; nobody else is started', async () => {
  const { all, a, calls } = setup();
  a.wake('s/1'); a.wake('s/2'); all.of('sam@example.com').wake('s/1');
  assert.equal(all.of('sam@example.com').status('s/1'), undefined);
  assert.deepEqual(a.status('s/1'), { status: 'queued' });
  await until(() => a.status('s/2')?.url === SESSION);
  assert.deepEqual([a.status('s/1')?.status, a.status('s/1')?.url], ['working', SESSION]);
  assert.deepEqual(calls, [{ url: URL_, auth: `Bearer ${TOKEN}` }]);
});

test('assistants: during a run no second start; what the run did not take starts the next one', async () => {
  const { a, calls } = setup();
  a.wake('s/1');
  await until(() => calls.length === 1);
  a.wake('s/2'); a.wake('s/3');
  await wait(60);
  assert.equal(calls.length, 1);
  a.read('s/2'); // the run picks 2 up itself
  a.handled('s/1'); a.handled('s/2');
  await until(() => calls.length === 2);
  assert.equal(a.status('s/2'), undefined);
  assert.equal(a.status('s/3')?.status, 'working');
  a.handled('s/3');
  await wait(80);
  assert.equal(calls.length, 2); // nothing left: no more starts
});

test('assistants: live steps go to the request being read; done runs end at once', async () => {
  const { a, calls } = setup({ grace: 5000 });
  a.step('Nobody works')(null); // no run: nothing recorded
  a.wake('s/1'); a.wake('s/2');
  await until(() => a.status('s/1')?.url === SESSION);
  assert.equal(a.status('s/1')?.step, undefined);
  a.read('s/1');
  const end = a.step('Changing a task');
  assert.deepEqual([a.status('s/1')?.step, a.status('s/1')?.thinking, a.status('s/2')?.step], ['Changing a task', undefined, 'Next in line']);
  end('Changed “Milk”');
  assert.deepEqual([a.status('s/1')?.step, a.status('s/1')?.thinking], ['Changed “Milk”', true]);
  a.handled('s/1');
  a.finished(); // 2 is still to do
  assert.equal(a.running(), true);
  a.handled('s/2');
  a.finished();
  assert.equal(a.running(), false);
  a.wake('s/1');
  await until(() => calls.length === 2);
});

test('mcp steps: in words, with titles; anything odd is harmless', () => {
  const call = (name: string, args: unknown = {}) => ({ method: 'tools/call', params: { name, arguments: args } });
  assert.equal(stepOf(call('dodo_list_tasks', { search: 'dentist' })), 'Looking for “dentist”');
  assert.equal(stepOf({ method: 'tools/list' }), null);
  for (const odd of [call('constructor'), call('dodo_create_task', { title: { a: 1 } }), call('dodo_list_tasks', null)]) assert.equal(typeof stepOf(odd), 'string');
  const result = (text: string, isError = false) => ({ result: { content: [{ type: 'text', text }], isError } });
  assert.equal(stepDone(call('dodo_update_task'), result('{"title":"Dentist"}')), 'Changed “Dentist”');
  assert.equal(stepDone(call('dodo_update_task'), result('Error', true)), null);
  assert.equal(stepDone(call('dodo_update_task'), null), null);
});

test('assistants: a failed start says why and is not repeated by itself', async () => {
  const { a, calls } = setup({}, 401);
  a.wake('s/1');
  await until(() => a.status('s/1')?.status === 'failed');
  assert.match(a.status('s/1')?.error || '', /token/);
  await wait(60);
  assert.equal(calls.length, 1);
  a.wake('s/1', { now: true });
  await until(() => calls.length === 2);
});

test('assistants: a run that does not finish is given up', async () => {
  const { a, calls } = setup({ giveUp: 30 });
  a.wake('s/1');
  await until(() => a.status('s/1')?.status === 'late');
  assert.equal(a.status('s/1')?.url, SESSION);
  a.wake('s/2');
  await until(() => calls.length === 2);
});

// ---------- the routes ----------
interface FakeIssue { number: number; title: string; body: string; state: string; labels: { name: string }[]; comments: { id: number; body: string; created_at: string }[]; updated_at: string }

async function routes(t: { after: (f: () => void) => void }, repo: string) {
  const issues: FakeIssue[] = [];
  const commits: { sha: string; subject: string }[] = [];
  let clock = Date.parse('2026-12-23T10:00:00Z');
  const now = () => new Date(clock += 1000).toISOString();
  const hold = { create: 0, onClose: null as (() => Promise<unknown>) | null };
  const out = (i: FakeIssue) => ({ ...i, html_url: `https://github.com/${repo}/issues/${i.number}`, created_at: '2026-12-23T10:00:00Z', comments: i.comments.length, user: { login: 'bot' } });
  const real = globalThis.fetch, env = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = 'test';
  globalThis.fetch = async (input, init) => {
    const u = new URL(String(input)), method = init?.method || 'GET', body = init?.body ? JSON.parse(String(init.body)) as Partial<FakeIssue> & { labels?: string[] } : {};
    if (u.hostname !== 'api.github.com') throw new Error('unexpected request');
    const m = /\/issues(?:\/(\d+)(\/comments)?)?$/.exec(u.pathname);
    if (u.pathname === '/user') return Response.json({ login: 'bot' });
    if (u.pathname.endsWith('/labels')) return Response.json(['new', 'in-progress', 'needs-you'].map(name => ({ name })));
    const edit = /\/issues\/comments\/(\d+)$/.exec(u.pathname);
    if (edit) { const c = issues.flatMap(i => i.comments).find(c => c.id === Number(edit[1]))!; c.body = body.body!; return Response.json({ ...c, html_url: `c${c.id}` }); }
    assert.ok(m, u.pathname);
    if (!m[1]) {
      if (method === 'GET') return Response.json(issues.filter(i => i.state === u.searchParams.get('state')).map(out));
      await wait(hold.create);
      const i: FakeIssue = { number: issues.length + 1, title: body.title!, body: body.body!, state: 'open', labels: [{ name: 'new' }], comments: [], updated_at: now() };
      issues.push(i);
      return Response.json(out(i));
    }
    const i = issues[Number(m[1]) - 1]!;
    if (m[2] && method === 'GET') return Response.json(i.comments.map(c => ({ ...c, html_url: `c${c.id}`, user: { login: 'bot' } })));
    if (m[2]) { const c = { id: clock, body: body.body!, created_at: now() }; i.comments.push(c); i.updated_at = c.created_at; return Response.json({ ...c, html_url: `c${c.id}`, user: { login: 'bot' } }); }
    if (method === 'PATCH') {
      if (body.state === 'closed') { const f = hold.onClose; hold.onClose = null; await f?.(); }
      if (body.state) i.state = body.state;
      if (body.labels) i.labels = (body.labels as unknown as string[]).map(name => ({ name }));
      i.updated_at = now();
    }
    return Response.json(out(i));
  };
  t.after(() => { globalThis.fetch = real; if (env === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = env; });

  const { a: assistant, calls } = setup();
  const space = { id: 's', repo, issues: new IssueRepo(repo), dir: os.tmpdir(), data: { space: { members: [{ email: ME, name: 'Alex', role: 'owner' }] }, tasks: [], projects: [] }, sync: {}, syncNow: async () => {}, commitsFor: async () => commits };
  const router = createRouter();
  issueRoutes(router); assistantRoutes(router);
  const user = (client: string | null) => ({ email: ME, name: 'Alex', client, visible: [{ s: space, role: 'owner' }], assistant, server: { publicUrl: '' } }) as unknown as User;
  const call = <T>(who: User, method: string, url: string, body: Body = {}) => { const u = new URL(url, 'http://x'); return router.dispatch(who, method, u.pathname, Object.fromEntries(u.searchParams), body) as Promise<T>; };
  return { commits, me: user(null), agent: user('Claude'), call, issues, calls, assistant, hold };
}
type Reply = { note?: string; waiting?: { number: number }[] };

test('requests: the same send twice makes one request; a new send makes another', async t => {
  const { me, call, issues, hold } = await routes(t, 'test/dup');
  hold.create = 20;
  const send = (key: string) => call<Issue>(me, 'POST', '/api/capture', { space: 's', text: 'Buy milk', key });
  const [a, b] = await Promise.all([send('k1'), send('k1')]);
  assert.deepEqual([a.number, b.number, (await send('k1')).number, issues.length], [1, 1, 1, 1]);
  assert.equal(a.assistant?.status, 'queued');
  assert.equal((await send('k2')).number, 2);
  const reply = () => call(me, 'POST', '/api/issues/s/1/comments', { text: 'and bread', key: 'r1' });
  await Promise.all([reply(), reply()]);
  assert.equal(issues[0]!.comments.length, 1);
});

test('requests: done lists the closed ones; a reply reopens it and wakes the assistant, an agent\'s does not', async t => {
  const { me, agent, call, issues, calls } = await routes(t, 'test/reopen');
  await call(me, 'POST', '/api/capture', { space: 's', text: 'Buy milk' });
  await until(() => calls.length === 1);
  await call(agent, 'GET', '/api/issues/s/1');
  await call(agent, 'POST', '/api/issues/s/1/close', { summary: 'Created Milk' });
  assert.deepEqual(await call(me, 'GET', '/api/issues'), []);
  const [done] = await call<Issue[]>(me, 'GET', '/api/issues?done=1');
  assert.deepEqual([done?.number, done?.state, done?.next], [1, 'closed', 'none']);
  await call(agent, 'POST', '/api/issues/s/1/comments', { text: 'One more thing' });
  assert.equal(issues[0]!.state, 'closed');
  await call(me, 'POST', '/api/issues/s/1/comments', { text: 'No, oat milk' });
  const [open] = await call<Issue[]>(me, 'GET', '/api/issues');
  assert.deepEqual([open?.number, open?.state, open?.next, open?.assistant?.status], [1, 'new', 'secretary', 'queued']);
  assert.deepEqual(await call(me, 'GET', '/api/issues?done=1'), []);
  await until(() => calls.length === 2);
});

test('requests: a reply the agent has not read keeps the request open', async t => {
  const { me, agent, call, issues, hold } = await routes(t, 'test/unread');
  await call(me, 'POST', '/api/capture', { space: 's', text: 'Buy milk' });
  const reply = (text: string) => call(me, 'POST', '/api/issues/s/1/comments', { text });
  const close = () => call<Reply>(agent, 'POST', '/api/issues/s/1/close', { summary: 'Done' });
  await call<IssueDetail>(agent, 'GET', '/api/issues/s/1');
  await reply('oat milk');
  assert.match((await close()).note || '', /not read/);
  assert.equal(issues[0]!.state, 'open');
  await reply('two');
  assert.match((await call<Reply>(agent, 'POST', '/api/issues/s/1/comments', { text: 'Which?', state: 'needs-you' })).note || '', /not read/);
  assert.deepEqual(issues[0]!.labels, [{ name: 'new' }]);
  await call(agent, 'GET', '/api/issues/s/1');
  hold.onClose = () => reply('wait'); // while it is being closed
  assert.match((await close()).note || '', /not read/);
  assert.equal(issues[0]!.state, 'open');
  await call(agent, 'GET', '/api/issues/s/1');
  assert.equal((await close()).note, undefined);
  assert.equal(issues[0]!.state, 'closed');
});

test('requests: a run marks what it reads, hears what is next, and its report gets the commits', async t => {
  const { me, agent, call, issues, calls, commits, assistant } = await routes(t, 'test/run');
  await call(me, 'POST', '/api/capture', { space: 's', text: 'One' });
  await until(() => calls.length === 1);
  await call(me, 'POST', '/api/capture', { space: 's', text: 'Two' });
  await call(agent, 'GET', '/api/issues/s/2?peek=1');
  assert.deepEqual([issues[1]!.labels, assistant.status('s/2')?.status], [[{ name: 'new' }], 'queued']);
  const one = await call<IssueDetail>(agent, 'GET', '/api/issues/s/1');
  assert.equal(one.state, 'in-progress');
  commits.push({ sha: 'abcdef1234', subject: 'Add task: One' });
  const closed = await call<Reply>(agent, 'POST', '/api/issues/s/1/close', { summary: 'Created One' });
  assert.deepEqual(closed.waiting?.map(w => w.number), [2]);
  assert.deepEqual([issues[0]!.state, issues[0]!.labels], ['closed', []]); // the mark did not come after the close
  await until(() => issues[0]!.comments[0]!.body.includes('abcdef1'));
  assert.match(issues[0]!.comments[0]!.body, /^Created One\n\n\*\*Changes\*\*[\s\S]*"as":"secretary"[^\n]*$/);
  await call(agent, 'GET', '/api/issues/s/2');
  assert.deepEqual((await call<Reply>(agent, 'POST', '/api/issues/s/2/comments', { text: 'Which?', state: 'needs-you' })).waiting, []);
  assert.equal(assistant.running(), false);
  await call(agent, 'GET', '/api/issues/s/2'); // an agent the person started: nothing is marked
  await wait(20);
  assert.deepEqual(issues[1]!.labels, [{ name: 'needs-you' }]);
  assert.equal(calls.length, 1);
});

test('assistant routes: only people in the browser', async t => {
  const { me, agent, call } = await routes(t, 'test/routes');
  assert.equal((await call<{ connected: boolean }>(me, 'GET', '/api/assistant')).connected, true);
  await assert.rejects(async () => call(agent, 'POST', '/api/assistant', { url: URL_, token: TOKEN }), /by the person/);
  await assert.rejects(async () => call(agent, 'POST', '/api/assistant/wake', { space: 's', number: 1 }), /by the person/);
});
