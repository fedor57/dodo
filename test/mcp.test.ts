// The MCP server speaks JSON-RPC over stdio; tool calls report dodo errors as tool errors; arguments are
// checked against the tool's inputSchema before anything is written.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRouter, inProcessApi } from '../server/api/router.ts';
import { batchRoutes } from '../server/api/routes/batch.ts';
import { eventRoutes } from '../server/api/routes/events.ts';
import { goalRoutes } from '../server/api/routes/goals.ts';
import { messageRoutes } from '../server/api/routes/messages.ts';
import { planRoutes } from '../server/api/routes/plans.ts';
import { projectRoutes } from '../server/api/routes/projects.ts';
import { stateRoutes } from '../server/api/routes/state.ts';
import { taskRoutes } from '../server/api/routes/tasks.ts';
import { Space } from '../server/store.ts';
import { TASK_FIELDS } from '../mcp/schema.ts';
import { ANNOTATE, createMcp } from '../mcp/tools.ts';
import { commitAll, initSpace } from '../scripts/init-space.ts';
import type { User } from '../server/types.ts';

// A JSON-RPC reply, as the test reads it (each has a result or an error).
type Reply = { id?: number; result: { serverInfo: { name: string }; tools: { name: string; inputSchema: { type: string }; annotations?: { title?: string; readOnlyHint?: boolean } }[]; isError?: boolean; content: { text: string }[] }; error: { code: number } };

test('mcp: initialize, list tools, tool error without a server', async () => {
  const p = spawn(process.execPath, ['mcp/dodo-mcp.ts'], { env: { ...process.env, DODO_URL: 'http://127.0.0.1:9', DODO_TOKEN: 'x' } });
  const replies: Reply[] = [];
  let buf = '';
  p.stdout.on('data', (c: Buffer) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { replies.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const send = (m: object) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/list' });
  send({ id: 3, method: 'tools/call', params: { name: 'dodo_create_task', arguments: { title: 'x', priority: 'p9' } } });
  send({ id: 4, method: 'nope' });
  send({ id: 5, method: 'tools/call', params: { name: 'dodo_goal_mark', arguments: { space: 'a', goal: 'goals/b', reached: 'false' } } });
  await new Promise<void>(r => { const t = setInterval(() => { if (replies.length >= 5) { clearInterval(t); r(); } }, 20); });
  p.stdin.end();
  const by = (id: number) => replies.find(m => m.id === id)!;
  assert.equal(by(1).result.serverInfo.name, 'dodo');
  assert.ok(by(2).result.tools.some(t => t.name === 'dodo_overview' && t.inputSchema.type === 'object'));
  for (const name of ['dodo_plan_get', 'dodo_plan_apply', 'dodo_messages', 'dodo_goals_get', 'dodo_goals_plan']) assert.ok(by(2).result.tools.some(t => t.name === name), name);
  // every tool has its title and hints (clients that confirm writes rely on them), and no entry is stale
  const tools = by(2).result.tools;
  for (const t of tools) assert.ok(t.annotations?.title && t.annotations.title !== t.name && typeof t.annotations.readOnlyHint === 'boolean', `annotations of ${t.name}`);
  assert.deepEqual(Object.keys(ANNOTATE).sort(), tools.map(t => t.name).sort());
  assert.equal(by(3).result.isError, true);
  assert.equal(by(4).error.code, -32601);
  assert.match(by(5).result.content[0]!.text, /^Error: reached must be a boolean, got the string "false"\. .*reconnect/); // before the server is asked
});

const GOAL = 'title: Band\nvision: We play\nresults:\n  - 2027-01-10 ★ First gig\n';
async function setup(t: TestContext) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-mcp-')), 'a');
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
  initSpace(dir, { name: 'T', owner: 'alex@example.com', ownerName: 'Alex' });
  fs.appendFileSync(path.join(dir, 'space.yaml'), 'goals: [week, month]\n');
  const files = {
    'goals/band.yaml': GOAL, 'projects/music/project.yaml': 'title: Music\nsections: [Gear]\n', 'inbox/parent.yaml': 'title: Parent\n', 'inbox/strings.yaml': 'title: Strings\n',
    'sources/calendar/family/gig.yaml': 'title: Gig\nstart: 2027-02-01 19:00\nend: 2027-02-01 22:00\nuid: gig\n',
  };
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  commitAll(dir, 'init');
  const s = await new Space({ id: 'a', path: dir }).load();
  s.sync.lastPull = Date.now();
  assert.deepEqual(s.problems, []);
  const router = createRouter();
  for (const add of [batchRoutes, eventRoutes, goalRoutes, messageRoutes, planRoutes, projectRoutes, stateRoutes, taskRoutes]) add(router);
  const rpc = createMcp({ api: inProcessApi(router, { email: 'alex@example.com', name: 'Alex', client: null, visible: [{ s, role: 'owner' }] } as unknown as User) });
  const raw = async (name: string, args: unknown) => (await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) as unknown as Reply).result;
  const call = async (name: string, args: object) => { const r = await raw(name, { space: 'a', ...args }); assert.ok(!r.isError, `${name} ${JSON.stringify(args)}: ${r.content[0]!.text}`); return JSON.parse(r.content[0]!.text); };
  const state = () => ['log --format=%H', 'status --porcelain'].map(x => execFileSync('git', x.split(' '), { cwd: dir, encoding: 'utf8' })).join('\n');
  /** the call is an error with this message, and nothing was written */
  const refused = async (name: string, args: unknown, message: RegExp) => {
    const before = state(), r = await raw(name, args);
    assert.ok(r.isError, `${name} ${JSON.stringify(args)} went through`);
    assert.match(r.content[0]!.text, message);
    assert.equal(state(), before);
  };
  return { call, refused, read: (f: string) => fs.readFileSync(path.join(dir, f), 'utf8'), exists: (f: string) => fs.existsSync(path.join(dir, f)) };
}

test('arguments of a wrong type are refused, nothing is written', async t => {
  const { refused, read } = await setup(t);
  const goal = { space: 'a', goal: 'goals/band' };
  await refused('dodo_goal_mark', { ...goal, kind: 'result', reached: 'false', text: 'An album' }, /reached must be a boolean, got the string "false"\. If your tool list is old, reconnect the dodo connector\./);
  await refused('dodo_goal_save', { ...goal, vision: 'null' }, /vision is the string "null": send null, or "" to clear/);
  await refused('dodo_goal_mark', { ...goal, record: '2027-01-10', remove: 'false' }, /remove must be a boolean/);
  await refused('dodo_goal_mark', { ...goal, text: 'x', reached: null }, /reached must be a boolean, got null \(leave it out instead\)/);
  await refused('dodo_goal_mark', { ...goal, kind: 'milestone', text: 'x' }, /kind must be one of progress, result, note, got the string "milestone"/);
  await refused('dodo_goal_save', { ...goal, links: ['projects/music', 5] }, /links\[1\] must be a string, got the number 5/);
  await refused('dodo_goal_mark', { space: 'a', text: 'x' }, /goal is required/);
  await refused('dodo_goal_save', 'a goal', /arguments must be an object/);
  // inside an operation: the whole call, also the good operations before it
  await refused('dodo_goals_plan', { space: 'a', scale: 'month', ops: [{ op: 'focus', goal: 'goals/band' }, { op: 'focus', goal: 'goals/band', rescale: 'false' }] }, /ops\[1\]\.rescale must be a boolean/);
  await refused('dodo_goals_plan', { space: 'a', scale: 'month', ops: '[{"op":"keep_all"}]' }, /ops must be a list, got the string/);
  await refused('dodo_apply', { space: 'a', operations: [{ op: 'create', title: 'Tuner' }, { op: 'update', id: 'inbox/strings', notes: 5 }] }, /operations\[1\]\.notes must be a string or null, got the number 5/);
  await refused('dodo_apply', { space: 'a', operations: [{ op: 'create', title: 'Tuner' }], dry_run: 'true' }, /dry_run must be a boolean/);
  assert.equal(read('goals/band.yaml'), GOAL);
});

test('correct arguments still work: an open result, null and "" clear', async t => {
  const { call, read, exists } = await setup(t);
  await call('dodo_goal_mark', { goal: 'goals/band', reached: false, text: 'An album' });
  assert.match(read('goals/band.yaml'), /\n {2}- ☆ An album\n/);
  await call('dodo_goal_mark', { goal: 'goals/band', record: '2027-01-10', remove: true });
  assert.doesNotMatch(read('goals/band.yaml'), /First gig/);
  for (const empty of [null, '']) {
    await call('dodo_goal_save', { goal: 'goals/band', vision: 'Loud' });
    assert.equal((await call('dodo_goal_save', { goal: 'goals/band', vision: empty })).vision, undefined);
    // every task field that takes null
    const set: Record<string, unknown> = {
      due: '2027-02-01', repeat: 'every mon', deadline: '2027-03-01', priority: 'p1', size: 'S', project: 'projects/music', section: 'Gear', parent: 'inbox/parent', who: 'Alex', notes: 'Light ones',
      name: 'Strings', at: 'every tue 17:00', cadence: 'weekly', aim: '5x/week', days: ['mon'], slot: 'evening', effort: '30m', rotate: 'weekly', until: '2027-06-01', remind: 'Alex', remind_at: '09:00', source: 'email',
    };
    assert.deepEqual(Object.keys(set).sort(), Object.keys(TASK_FIELDS).filter(k => k !== 'title').sort());
    const needs: Record<string, object> = { repeat: { due: '2027-02-01' }, due: { repeat: 'every mon' }, section: { project: 'projects/music' } };
    const made = await call('dodo_apply', { operations: Object.entries(set).map(([k, v]) => ({ op: 'create', title: `Try ${k}`, ...needs[k], [k]: v })) });
    const ids = new Map(Object.keys(set).map((k, n) => [k, made.results[n].id as string]));
    for (const [k, id] of ids) assert.ok((await call('dodo_get_task', { id }))[k], `${k} is set`);
    const cleared = await call('dodo_apply', { operations: [...ids].map(([k, id]) => ({ op: 'update', id, [k]: empty })) });
    for (const [n, k] of [...ids.keys()].entries()) {
      const task = await call('dodo_get_task', { id: cleared.results[n].id });
      assert.equal(task[k], k === 'project' ? 'inbox' : undefined, `${k}: ${JSON.stringify(empty)} clears`);
      if (k === 'due') assert.equal(task.repeat, undefined);
    }
    await call('dodo_apply', { operations: cleared.results.map((x: { id: string }) => ({ op: 'delete', id: x.id })) });
    // the other tools
    await call('dodo_goals_plan', { period: '2027-01', ops: [{ op: 'set', planned: true, notes: 'Less' }] });
    const period = await call('dodo_goals_plan', { period: '2027-01', ops: [{ op: 'set', planned: empty, notes: empty }] });
    assert.deepEqual([period.notes_on_period, /^\d/.test(period.planned)], [undefined, false]);
    await call('dodo_plan_apply', { period: '2027-01-W1', ops: [{ op: 'set', status: 'draft', note: 'Short', review: 'Fine' }] });
    const week = await call('dodo_plan_apply', { period: '2027-01-W1', ops: [{ op: 'set', status: empty, note: empty, review: empty }] });
    assert.deepEqual([week.status, week.note, week.review], [undefined, undefined, undefined]);
    const event = { path: 'sources/calendar/family/gig' };
    await call('dodo_update_event', { ...event, who: 'Alex', name: 'Gig' });
    const e = await call('dodo_update_event', { ...event, who: empty, name: empty });
    assert.deepEqual([e.who, e.name], [undefined, undefined]);
    const m = await call('dodo_messages', { action: 'add', title: 'Pass', who: 'Alex', at: 'every sat 07:00-10:00', until: '2099-06-01', alert: '07:45 30m', notes: 'In the bag' });
    const plain = await call('dodo_messages', { action: 'update', id: m.id, who: empty, at: empty, until: empty, alert: empty, notes: empty });
    assert.deepEqual([plain.for, plain.until, plain.alert, plain.notes, plain.repeating], [undefined, undefined, undefined, undefined, undefined]);
    await call('dodo_messages', { action: 'remove', id: plain.id });
    const about = () => (exists('projects/music/README.md') ? read('projects/music/README.md') : '');
    await call('dodo_update_project', { project: 'projects/music', description: 'Songs and gigs' });
    assert.match(about(), /Songs and gigs/);
    await call('dodo_update_project', { project: 'projects/music', description: empty, parent: empty });
    assert.doesNotMatch(about(), /Songs and gigs/);
  }
});
