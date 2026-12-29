// The archive: reading what was completed (server/archive.ts), moves that keep archived tasks with their
// project, reopening, and the endpoint.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Space } from '../server/store.ts';
import * as engine from '../server/engine.ts';
import { completed, completedYears } from '../server/archive.ts';
import { createRouter } from '../server/api/router.ts';
import { completedRoutes } from '../server/api/routes/completed.ts';
import { taskRoutes } from '../server/api/routes/tasks.ts';
import { stateOf } from '../server/api/shape.ts';
import { localStamp } from '../server/format.ts';
import { initSpace, commitAll } from '../scripts/init-space.ts';
import { validateSpace } from '../scripts/validate.ts';
import type { Actor, User } from '../server/types.ts';
import type { CompletedTasks, Task, TaskResult } from '../shared/types.ts';

const me = { email: 'o@x.y', name: 'O' } as Actor;
const YEAR = Number(localStamp('Europe/London').slice(0, 4));

async function setup(files: Record<string, string>) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-archive-')), 'a');
  initSpace(dir, { name: 'T', owner: 'o@x.y' });
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  commitAll(dir, 'init');
  const s = await new Space({ id: 'a', path: dir }).load();
  s.sync.lastPull = Date.now();
  return { dir, s, has: (f: string) => fs.existsSync(path.join(dir, f)), read: (f: string) => fs.readFileSync(path.join(dir, f), 'utf8') };
}
const task = (title: string, done = '', more = '') => `title: ${title}\n${more}${done ? `done: ${done}\n` : ''}`;
const ids = (list: { home: string }[]) => list.map(d => d.home);
const MUSIC = {
  'projects/music/project.yaml': 'title: Music\n',
  'projects/music/open.yaml': task('Open'),
  'projects/music/fresh.yaml': task('Fresh', `${YEAR}-01-02 10:00`),
  [`archive/${YEAR - 1}/projects/music/old.yaml`]: task('Old', `${YEAR - 1}-12-30 10:00`),
  [`archive/${YEAR - 1}/projects/music/older.yaml`]: task('Older', `${YEAR - 1}-03-01 10:00`),
  [`archive/${YEAR - 3}/projects/music/ancient.yaml`]: task('Ancient', `${YEAR - 3}-03-01 10:00`),
  [`archive/${YEAR}/inbox/note.yaml`]: task('Note', `${YEAR}-01-01 10:00`),
};

test('completed: a range over New Year, live and archived in one list; other years stay closed', async () => {
  const { s, dir } = await setup(MUSIC);
  // An unreadable folder for a year out of the range: opening it would show.
  assert.deepEqual(ids(await completed(s, `${YEAR - 1}-12-01`, `${YEAR}-01-31`, 'projects/music')), ['projects/music/fresh', 'projects/music/old']);
  assert.deepEqual(ids(await completed(s, `${YEAR - 1}-12-01`, `${YEAR}-01-31`)), ['projects/music/fresh', 'inbox/note', 'projects/music/old']);
  assert.deepEqual(await completedYears(s, 'projects/music'), [YEAR, YEAR - 1, YEAR - 3]);
  // Kept in memory until the Space is loaded again.
  fs.rmSync(path.join(dir, `archive/${YEAR - 1}/projects/music/old.yaml`));
  assert.equal((await completed(s, `${YEAR - 1}-12-01`, `${YEAR}-01-31`, 'projects/music')).length, 2);
  await s.load();
  assert.equal((await completed(s, `${YEAR - 1}-12-01`, `${YEAR}-01-31`, 'projects/music')).length, 1);
});

test('completed: nothing of the archive is read when the state is loaded', async () => {
  const { s } = await setup({ ...MUSIC, [`archive/${YEAR}/projects/music/broken.yaml`]: 'title: [broken\n' });
  assert.deepEqual(s.problems, []);
  const st = JSON.stringify(stateOf(s, 'owner'));
  assert.ok(!st.includes('Ancient') && !st.includes('"Old"') && !st.includes('Note'));
  assert.equal((await completed(s, `${YEAR}-01-01`, `${YEAR}-12-31`)).length, 2); // the broken one is left out
});

test('archive: sub-tasks archived before their parent and with it', async () => {
  const { s, has } = await setup({
    'projects/music/project.yaml': 'title: Music\n',
    'projects/music/tour.yaml': task('Tour'),
    'projects/music/tour/van.yaml': task('Van', `${YEAR - 1}-02-01 10:00`),
    'projects/music/tour/hotel.yaml': task('Hotel'),
  });
  await s.change('archive', null, (tx, d) => engine.archiveDone(tx, d));
  assert.ok(has(`archive/${YEAR - 1}/projects/music/tour/van.yaml`) && has('projects/music/tour/hotel.yaml'));
  const [van] = await completed(s, `${YEAR - 1}-01-01`, `${YEAR - 1}-12-31`, 'projects/music');
  assert.equal(van!.task.project, 'projects/music');
  assert.equal(van!.task.parent, 'projects/music/tour');
  // The parent is renamed: its archived sub-task goes with it.
  await s.change('rename', me, (tx, d) => engine.updateTask(tx, d, 'projects/music/tour', { title: 'Spring tour' }));
  assert.ok(has(`archive/${YEAR - 1}/projects/music/spring-tour/van.yaml`));
  // Closed together: the sub-task is there, marked as closed with its parent. Archived, they stay one thing.
  await s.change('done', me, (tx, d) => engine.completeTask(tx, d, 'projects/music/spring-tour'));
  const all = await completed(s, `${YEAR}-01-01`, `${YEAR}-12-31`, 'projects/music');
  assert.deepEqual(all.map(d => [d.home, d.withParent]), [['projects/music/spring-tour', false], ['projects/music/spring-tour/hotel', true]]);
  await s.change('archive', null, (tx, d) => engine.archiveDone(tx, d, -1));
  assert.ok(has(`archive/${YEAR}/projects/music/spring-tour.yaml`) && has(`archive/${YEAR}/projects/music/spring-tour/hotel.yaml`));
});

test('archive: a project rename and move take its archived tasks along, links too', async () => {
  const { s, has, read } = await setup({ ...MUSIC, 'projects/art/project.yaml': 'title: Art\n', [`archive/${YEAR - 1}/projects/band/old.yaml`]: task('Old', `${YEAR - 1}-05-01 10:00`),
    'inbox/see.yaml': task('See', '', `notes: "[[archive/${YEAR - 1}/projects/music/old]] and [[archive/${YEAR - 3}/projects/music/ancient]]"\n`) });
  await s.change('rename', me, (tx, d) => engine.updateProject(tx, d, 'projects/music', { title: 'Band' }));
  // archive/<last year>/projects/band was there already, with a task of the same name.
  assert.deepEqual(ids(await completed(s, `${YEAR - 1}-01-01`, `${YEAR}-12-31`, 'projects/band')), ['projects/band/fresh', 'projects/band/old-2', 'projects/band/old', 'projects/band/older']);
  assert.match(read('inbox/see.yaml'), new RegExp(`archive/${YEAR - 1}/projects/band/old-2\\]\\] and \\[\\[archive/${YEAR - 3}/projects/band/ancient\\]`));
  assert.ok(!has(`archive/${YEAR - 1}/projects/music`) && !has(`archive/${YEAR - 3}/projects/music`));
  await s.change('move', me, (tx, d) => engine.updateProject(tx, d, 'projects/band', { parent: 'projects/art' }));
  assert.equal((await completed(s, `${YEAR - 1}-01-01`, `${YEAR}-12-31`, 'projects/art')).length, 4);
  assert.deepEqual(await completedYears(s, 'projects/art'), []); // a sub-project's are its own
});

test('archive: a deleted project joins its archived tasks, and is found by its old and its new path', async () => {
  const { s, has } = await setup({ ...MUSIC, [`archive/${YEAR}/projects/music/open.yaml`]: task('Open', `${YEAR}-01-01 09:00`), 'projects/music/last-year.yaml': task('Last year', `${YEAR - 1}-12-31 10:00`) });
  const dest = await s.change('delete', me, (tx, d) => engine.deleteProject(tx, d, 'projects/music'));
  assert.equal(dest, `archive/${YEAR}/projects/music`);
  assert.ok(!has('projects/music') && !has(`archive/${YEAR}/projects/music-2`));
  assert.ok(has(`archive/${YEAR - 1}/projects/music/last-year.yaml`)); // each year holds what was done in it
  assert.ok(has(`archive/${YEAR}/projects/music/open-2.yaml`)); // the open one, under a free name
  for (const p of [dest, 'projects/music']) {
    assert.deepEqual(ids(await completed(s, `${YEAR - 1}-12-01`, `${YEAR}-12-31`, p)), ['projects/music/fresh', 'projects/music/open', 'projects/music/last-year', 'projects/music/old'], p);
  }
  assert.deepEqual(validateSpace(s.dir).filter(e => !e.warning), []);
});

test('reopen: an archived task returns to its project, under a free name, links follow; a gone project: the Inbox', async () => {
  const at = `archive/${YEAR - 1}/projects/music`;
  const { s, read, has } = await setup({ ...MUSIC, 'projects/music/old.yaml': task('Old'), [`${at}/old/part.yaml`]: task('Part', `${YEAR - 1}-12-30 10:00`),
    [`${at}/older.yaml`]: task('Older', `${YEAR - 1}-03-01 10:00`, 'section: Gone\n'), [`archive/${YEAR - 1}/projects/sold/x.yaml`]: task('X', `${YEAR - 1}-03-01 10:00`), 'inbox/see.yaml': task('See', '', `notes: "[[${at}/old]]"\n`) });
  const p = await s.change('reopen', me, (tx, d) => engine.reopenTask(tx, d, `${at}/old`));
  assert.equal(p, 'projects/music/old-2');
  assert.ok(!engine.taskAt(s.data, p)!.done && has('projects/music/old-2/part.yaml') && !has(`${at}/old.yaml`));
  assert.match(read('inbox/see.yaml'), /\[\[projects\/music\/old-2\]\]/);
  const q = await s.change('reopen', me, (tx, d) => engine.reopenTask(tx, d, `${at}/older`));
  assert.equal(engine.taskAt(s.data, q)!.section, null);
  assert.equal(await s.change('reopen', me, (tx, d) => engine.reopenTask(tx, d, `archive/${YEAR - 1}/projects/sold/x`)), 'inbox/x');
  await assert.rejects(s.change('no', me, (tx, d) => engine.reopenTask(tx, d, 'archive/2020/projects/../../space')), /No such task/);
  await assert.rejects(s.change('no', me, (tx, d) => engine.updateTask(tx, d, `archive/${YEAR - 3}/projects/music/ancient`, { title: 'y' })), /reopen it first/);
  assert.deepEqual(validateSpace(s.dir).filter(e => !e.warning), []);
});

test('api: completed, an archived task, reopen', async () => {
  const { s } = await setup({ ...MUSIC, 'projects/music/songs/project.yaml': 'title: Songs\n', [`archive/${YEAR - 1}/projects/music/songs/intro.yaml`]: task('Intro', `${YEAR - 1}-12-31 10:00`) });
  const router = createRouter();
  completedRoutes(router); taskRoutes(router);
  const user = { email: 'o@x.y', name: 'O', client: null, visible: [{ s, role: 'owner' }] } as unknown as User;
  const call = async <T>(method: string, url: string) => { const u = new URL(url, 'http://x'); return await router.dispatch(user, method, u.pathname, Object.fromEntries(u.searchParams), {}) as T; };
  const range = `from=${YEAR - 1}-12-01&to=${YEAR}-01-31`;
  const r = await call<CompletedTasks>('GET', `/api/completed/a?project=projects%2Fmusic&${range}`);
  assert.deepEqual(r.tasks.map(t => [t.title, t.day, t.archived]), [['Fresh', `${YEAR}-01-02`, undefined], ['Old', `${YEAR - 1}-12-30`, true]]);
  assert.deepEqual(r.years, [YEAR, YEAR - 1, YEAR - 3]);
  assert.equal((await call<CompletedTasks>('GET', `/api/completed/a?project=projects%2Fmusic&sub=1&${range}`)).tasks.length, 3);
  await assert.rejects(call('GET', `/api/completed/a?from=${YEAR - 2}-01-01&to=${YEAR}-01-31`), /at most 366 days/);
  await assert.rejects(call('GET', '/api/completed/a?from=2026-02-31&to=2026-03-01'), /must be a date/);
  const id = encodeURIComponent(r.tasks[1]!.id);
  assert.equal((await call<Task>('GET', `/api/tasks/a/${id}`)).projectId, 'projects/music');
  assert.equal((await call<TaskResult>('POST', `/api/tasks/a/${id}/reopen`)).id, 'projects/music/old');
  await assert.rejects(call('GET', `/api/tasks/a/${id}`), /No such task/);
});
