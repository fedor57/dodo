// A v3 Space through the engine, and sync between two working copies through a bare remote.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Space } from '../server/store.ts';
import * as engine from '../server/engine.ts';
import { initSpace, commitAll } from '../scripts/init-space.ts';
import { validateSpace } from '../scripts/validate.ts';
import type { Actor } from '../server/types.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
const me = { email: 'o@x.y', name: 'O' } as Actor; // no client, no request

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-test-'));
  const remote = path.join(tmp, 'remote.git');
  git(tmp, 'init', '-q', '--bare', '-b', 'main', remote);
  const a = path.join(tmp, 'a');
  initSpace(a, { name: 'T', owner: 'o@x.y', remote });
  fs.mkdirSync(path.join(a, 'projects/home'), { recursive: true });
  fs.writeFileSync(path.join(a, 'projects/home/project.yaml'), 'title: Home\nsections: [Calls]\n');
  fs.mkdirSync(path.join(a, 'inbox'));
  for (const n of ['one', 'two']) fs.writeFileSync(path.join(a, `inbox/${n}.yaml`), `title: ${n}\n`);
  commitAll(a, 'init');
  git(a, 'push', '-q', '-u', 'origin', 'main');
  const b = path.join(tmp, 'b');
  git(tmp, 'clone', '-q', remote, b);
  return { tmp, a, b };
}

test('engine: create, rename with link rewrite, sub-tasks follow, one commit each', async () => {
  const { tmp, a } = setup();
  const S = await new Space({ id: 'a', path: a }).load();
  const p = await S.change('add', me, (tx, d) => engine.createTask(tx, d, { title: 'Позвонить маме', project: 'projects/home', section: 'Calls' }));
  assert.equal(p, 'projects/home/pozvonit-mame');
  const sub = await S.change('sub', me, (tx, d) => engine.createTask(tx, d, { title: 'Find number', parent: p }));
  assert.equal(sub, 'projects/home/pozvonit-mame/find-number');
  await S.change('link', me, (tx, d) => engine.updateTask(tx, d, 'inbox/one', { description: `See [[${sub}]]` }));
  const q = await S.change('rename', me, (tx, d) => engine.updateTask(tx, d, p, { title: 'Call mum' }));
  assert.equal(q, 'projects/home/call-mum');
  assert.ok(engine.taskAt(S.data, 'projects/home/call-mum/find-number'));
  assert.match(fs.readFileSync(path.join(a, 'inbox/one.yaml'), 'utf8'), /\[\[projects\/home\/call-mum\/find-number\]\]/);
  assert.equal(fs.readFileSync(path.join(a, 'projects/home/call-mum.yaml'), 'utf8'), 'title: Call mum\nsection: Calls\n');
  // created / updated come from git, following the rename.
  const t = engine.taskAt(S.data, q)!;
  assert.ok(t.created && t.created <= t.updated && !t.createdFile);
  assert.equal(git(a, 'log', '-1', '--format=%s'), 'rename\n');
  assert.equal(git(a, 'status', '--porcelain'), '');
  // Moving to the Inbox drops the section; the same name in the target folder gets a suffix.
  await S.change('dup', me, (tx, d) => engine.createTask(tx, d, { title: 'Call mum' }));
  const moved = await S.change('move', me, (tx, d) => engine.updateTask(tx, d, q, { project: 'inbox' }));
  assert.equal(moved, 'inbox/call-mum-2');
  assert.equal(engine.taskAt(S.data, moved)!.section, null);
  // Completing completes sub-tasks; a recurring task moves on and is logged instead.
  await S.change('done', me, (tx, d) => engine.completeTask(tx, d, moved));
  assert.ok(engine.taskAt(S.data, moved + '/find-number')!.done);
  const r = await S.change('rec', me, (tx, d) => engine.createTask(tx, d, { title: 'Rent', due: '2026-01-25', repeat: 'every 25th' }));
  const res = await S.change('rec done', me, (tx, d) => engine.completeTask(tx, d, r));
  assert.equal(res.previousDate, '2026-01-25');
  assert.ok(engine.taskAt(S.data, r)!.due! > '2026-01-25');
  assert.ok(!engine.taskAt(S.data, r)!.done);
  assert.equal(fs.readdirSync(path.join(a, 'log')).length, 1);
  // A second completion of the same instance (a double tap) leaves it as it is: no commit.
  const next = engine.taskAt(S.data, r)!.due!;
  const head = git(a, 'rev-parse', 'HEAD');
  const again = await S.change('rec done again', me, (tx, d) => engine.completeTask(tx, d, r, '2026-01-25'));
  assert.equal(again.previousDate, undefined);
  assert.equal(engine.taskAt(S.data, r)!.due, next);
  assert.equal(git(a, 'rev-parse', 'HEAD'), head);
  // Projects: order lists in space.yaml, rename updates them.
  const g = await S.change('p', me, (tx, d) => engine.createProject(tx, d, { title: 'Garden' }));
  await S.change('order', me, (tx, d) => engine.reorderProjects(tx, d, [g, 'projects/home']));
  assert.deepEqual(S.data.space.order, ['garden', 'home']);
  await S.change('ren', me, (tx, d) => engine.updateProject(tx, d, g, { title: 'Garden plans' }));
  assert.deepEqual(S.data.space.order, ['garden-plans', 'home']);
  assert.equal(fs.readFileSync(path.join(a, 'projects/garden-plans/project.yaml'), 'utf8'), 'title: Garden plans\n');
  // A failing change leaves no trace.
  await assert.rejects(S.change('bad', me, async (tx, d) => { await engine.createTask(tx, d, { title: 'x' }); throw new Error('boom'); }));
  assert.equal(git(a, 'status', '--porcelain'), '');
  assert.deepEqual(validateSpace(a).filter(e => !e.warning), []);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('engine: size is set, changed and cleared, and the file stays valid', async () => {
  const { tmp, a } = setup();
  const S = await new Space({ id: 'a', path: a }).load();
  const p = await S.change('add', me, (tx, d) => engine.createTask(tx, d, { title: 'Read the papers', project: 'projects/home', size: 'L' }));
  assert.equal(fs.readFileSync(path.join(a, p + '.yaml'), 'utf8'), 'title: Read the papers\nsize: L\n');
  await S.change('resize', me, (tx, d) => engine.updateTask(tx, d, p, { size: 'S' }));
  assert.equal(engine.taskAt(S.data, p)!.size, 'S');
  assert.deepEqual(validateSpace(a).filter(e => !e.warning), []);
  await S.change('clear', me, (tx, d) => engine.updateTask(tx, d, p, { size: null }));
  assert.equal(fs.readFileSync(path.join(a, p + '.yaml'), 'utf8'), 'title: Read the papers\n');
  // A task created without one has no line and nothing to show.
  const q = await S.change('plain', me, (tx, d) => engine.createTask(tx, d, { title: 'Nothing special' }));
  assert.equal(engine.taskAt(S.data, q)!.size, null);
  assert.equal(fs.readFileSync(path.join(a, q + '.yaml'), 'utf8'), 'title: Nothing special\n');
  // A size the files do not use is kept, reported by the validator, and counts as none.
  fs.writeFileSync(path.join(a, q + '.yaml'), 'title: Nothing special\nsize: XXL\n');
  commitAll(a, 'odd size');
  await S.load();
  assert.equal(engine.taskAt(S.data, q)!.size, 'XXL');
  assert.ok(validateSpace(a).some(e => !e.warning && /size/.test(e.text)));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('sync: different files rebase; the same file -> the newer commit wins', async () => {
  const { tmp, a, b } = setup();
  const A = await new Space({ id: 'a', path: a }).load();
  const B = await new Space({ id: 'b', path: b }).load();
  await A.change('edit one', me, (tx, d) => engine.updateTask(tx, d, 'inbox/one', { description: 'from A' }));
  await B.change('edit two', me, (tx, d) => engine.updateTask(tx, d, 'inbox/two', { description: 'from B' }));
  clearTimeout(A.pushTimer); clearTimeout(B.pushTimer);
  await A.syncNow(); await B.syncNow(); await A.syncNow();
  assert.equal(B.sync.error, null);
  for (const S of [A, B]) assert.deepEqual(['inbox/one', 'inbox/two'].map(p => engine.taskAt(S.data, p)!.description), ['from A', 'from B']);

  // Same file on both sides: B's edit is newer and wins on both copies.
  const edit = (S: Space, text: string) => S.change(text, me, (tx, d) => engine.updateTask(tx, d, 'inbox/one', { description: text }));
  await edit(A, 'A older');
  await new Promise(r => setTimeout(r, 1100)); // commit times have one-second resolution
  await edit(B, 'B newer');
  clearTimeout(A.pushTimer); clearTimeout(B.pushTimer);
  await A.syncNow(); await B.syncNow(); await A.syncNow();
  for (const S of [A, B]) {
    assert.equal(S.sync.error, null);
    assert.equal(engine.taskAt(S.data, 'inbox/one')!.description, 'B newer');
    assert.equal(git(S.dir, 'status', '--porcelain'), '');
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('load: unreadable files are skipped and reported, the rest loads', async () => {
  const { tmp, a } = setup();
  fs.writeFileSync(path.join(a, 'inbox/two.yaml'), 'title: [broken\n');
  fs.mkdirSync(path.join(a, 'projects/bad name'));
  fs.writeFileSync(path.join(a, 'projects/bad name/project.yaml'), 'title: X\n');
  const S = await new Space({ id: 'a', path: a }).load();
  assert.deepEqual(S.problems.map(x => x.file), ['inbox/two.yaml', 'projects/bad name/']);
  assert.deepEqual(S.data.tasks.map(t => t.path), ['inbox/one']);
  // A new task never takes the broken file's name.
  const p = await S.change('add', me, (tx, d) => engine.createTask(tx, d, { title: 'two' }));
  assert.equal(p, 'inbox/two-2');
  assert.equal(fs.readFileSync(path.join(a, 'inbox/two.yaml'), 'utf8'), 'title: [broken\n');
  // A broken space.yaml after the first load keeps the last good settings.
  fs.writeFileSync(path.join(a, 'space.yaml'), 'name: [x\n');
  await S.load();
  assert.equal(S.data.space.name, 'T');
  assert.ok(S.problems.some(x => x.file === 'space.yaml'));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('engine: a repeating task moves its deadline with it, and ends at until', async () => {
  const { tmp, a } = setup();
  const S = await new Space({ id: 'a', path: a }).load();
  // Mondays in 2030 (dates far ahead: the next date is the first one after the real today)
  const p = await S.change('add', me, (tx, d) => engine.createTask(tx, d, { title: 'Homework', due: '2030-01-07', repeat: 'every mon', deadline: '2030-01-10', until: '2030-01-20' }));
  const r = await S.change('done', me, (tx, d) => engine.completeTask(tx, d, p));
  let t = engine.taskAt(S.data, p)!;
  assert.deepEqual([t.due, t.deadline, t.done], ['2030-01-14', '2030-01-17', null]);
  await S.change('undo', me, (tx, d) => engine.reopenTask(tx, d, p, r.previousDate));
  t = engine.taskAt(S.data, p)!;
  assert.deepEqual([t.due, t.deadline], ['2030-01-07', '2030-01-10']);
  await S.change('done', me, (tx, d) => engine.completeTask(tx, d, p));
  await S.change('done', me, (tx, d) => engine.completeTask(tx, d, p)); // the next Monday is past until: it ends
  t = engine.taskAt(S.data, p)!;
  assert.equal(t.due, '2030-01-14');
  assert.ok(t.done);
  assert.match(fs.readFileSync(path.join(a, p + '.yaml'), 'utf8'), /^until: 2030-01-20$/m);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('history: a task\'s changes with their lines and requests, followed through a rename', async () => {
  const { a } = setup();
  const S = await new Space({ id: 'a', path: a }).load();
  await S.change('Edit task: one', { ...me, client: 'Claude', request: 7 }, (tx, d) => engine.updateTask(tx, d, 'inbox/one', { deadline: '2026-12-31' }));
  const id = await S.change('Rename: one', me, (tx, d) => engine.updateTask(tx, d, 'inbox/one', { title: 'First thing' }));
  const h = await S.historyOf(id);
  assert.deepEqual(h.map(c => c.subject), ['Rename: one', 'Edit task: one', 'init']);
  assert.deepEqual([h[1]?.request, h[1]?.via, h[1]?.by], [7, 'Claude', 'O']);
  assert.match(h[1]?.lines || '', /^\+deadline: .*2026-12-31/m);
  assert.doesNotMatch(h[0]?.lines || '', /^(\+\+\+|---)/m);
  // A new task much like another one does not get the other's history.
  const add = (title: string) => S.change(`Add task: ${title}`, me, (tx, d) => engine.createTask(tx, d, { title, source: 'https://github.com/a/b/issues/1', project: 'inbox' }));
  await add('Buy oat milk');
  assert.deepEqual((await S.historyOf(await add('Buy oat bread'))).map(c => c.subject), ['Add task: Buy oat bread']);
});
