// Goals (server/goals.ts): what a period shows, marks computed from tasks, ticks, routines, the archive
// and lower goals, changes, and a whole review through the MCP tools alone. "Now" is Wednesday
// 10 February 2027, noon in London.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as engine from '../server/engine.ts';
import * as goals from '../server/goals.ts';
import { createRouter, inProcessApi } from '../server/api/router.ts';
import { goalRoutes } from '../server/api/routes/goals.ts';
import { stateRoutes } from '../server/api/routes/state.ts';
import { planRoutes } from '../server/api/routes/plans.ts';
import { projectRoutes } from '../server/api/routes/projects.ts';
import { sectionRoutes } from '../server/api/routes/sections.ts';
import { batchRoutes } from '../server/api/routes/batch.ts';
import { taskRoutes } from '../server/api/routes/tasks.ts';
import { parseGoal, readItem, serializeGoal, writeItem } from '../server/kinds/goal.ts';
import { applyPlanOps, nowStamp } from '../server/plans.ts';
import { Space } from '../server/store.ts';
import { createMcp } from '../mcp/tools.ts';
import { initSpace, commitAll } from '../scripts/init-space.ts';
import { validateSpace } from '../scripts/validate.ts';
import type { Actor, User } from '../server/types.ts';
import type { GoalPeriod, GoalRecord, PlanOp } from '../shared/types.ts';

const me = { email: 'alex@example.com', name: 'Alex' } as Actor;
const router = createRouter();
for (const add of [goalRoutes, stateRoutes, planRoutes, projectRoutes, sectionRoutes, taskRoutes, batchRoutes]) add(router);

async function setup(t: TestContext, files: Record<string, string>) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-02-10T12:00:00Z') });
  const env = { ...process.env };
  process.env.GIT_AUTHOR_DATE = process.env.GIT_COMMITTER_DATE = '2027-02-10T12:00:00Z'; // git has its own clock
  t.after(() => { process.env = env; });
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-goals-')), 'a');
  initSpace(dir, { name: 'T', owner: 'alex@example.com', ownerName: 'Alex' });
  fs.appendFileSync(path.join(dir, 'space.yaml'), 'goals: [week, month, season, year]\n');
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  commitAll(dir, 'init');
  const s = await new Space({ id: 'a', path: dir }).load();
  s.sync.lastPull = Date.now();
  assert.deepEqual(s.problems, []);
  const user = { email: 'alex@example.com', name: 'Alex', client: null, visible: [{ s, role: 'owner' }] } as unknown as User;
  const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8');
  const commits = () => Number(execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: dir, encoding: 'utf8' }));
  const plan = (period: string, ...ops: PlanOp[]) => s.change('plan', me, (tx, d) => applyPlanOps(tx, d, period, ops, nowStamp(d)));
  const open = (id: string) => goals.goalOut(s, id, 'Alex');
  /** the marks of a goal as "10 kind text", oldest first */
  const marks = async (id: string) => (await open(id)).history.flatMap(h => h.records).toReversed().filter(r => r.kind !== 'note').map(short);
  return { dir, s, user, read, commits, plan, open, marks, valid: () => assert.deepEqual(validateSpace(dir).filter(x => !x.warning), []) };
}
const short = (r: GoalRecord) => `${r.date.slice(5)} ${r.kind === 'result' ? '★' : '✓'} ${r.text}`;
const shown = (p: GoalPeriod) => p.goals.map(g => g.title + (g.carried ? ` < ${g.carried.label}` : ''));
const goal = (title: string, more = '') => `title: ${title}\n${more}`;

test('goal file: round trip, results and progress', () => {
  const text = `title: Learn the songs
vision: We play without the sheets.
for: [play-in-a-band]
links: ["[[projects/music/songs]]", "[[projects/music/buy-strings]]"]
mood: good
results:
  - 2027-01-10 ★ [[projects/music/gig]] First gig
  - "☆ A recording: one we like"
progress:
  - 2027-01-04 19:30 ✓ Agreed the set list
comments:
  - Alex, 2027-01-06 10:10: The third song may be too fast
`;
  const g = parseGoal(text, 'goals/learn-the-songs');
  assert.deepEqual([g.for, g.links], [['play-in-a-band'], ['projects/music/songs', 'projects/music/buy-strings']]);
  assert.equal(serializeGoal(g), text);
  assert.deepEqual(readItem('result', '2027-01-10 ★ [[projects/music/gig|Gig]] First gig'), { at: '2027-01-10', kind: 'result', open: false, task: 'projects/music/gig', text: 'First gig' });
  // written by hand: the list says what it is, a date that it happened
  assert.deepEqual(['☆ Paid', 'Paid', '2027-01-15 ☆ Paid', '2027-01-15 Paid'].map(x => writeItem(readItem('result', x))), ['☆ Paid', '☆ Paid', '2027-01-15 ★ Paid', '2027-01-15 ★ Paid']);
  assert.equal(writeItem(readItem('progress', '2027-01-15 Called')), '2027-01-15 ✓ Called');
  assert.equal(parseGoal('title: Map\nprogress:\n  - 2027-01-04 ✓ Called: the office\n', 'goals/map').items[0]!.text, 'Called: the office');
});

const MUSIC = {
  'projects/music/project.yaml': 'title: Music\n',
  'projects/music/songs/project.yaml': 'title: Songs\n',
  'projects/music/songs/chords.yaml': 'title: Prepare the chords\ndone: 2027-02-06 10:00\n',
  'projects/music/songs/open.yaml': 'title: Open\n',
  'projects/music/strings.yaml': 'title: Buy strings\ndone: 2027-02-02 09:00\n',
  'projects/music/strings/shop.yaml': 'title: Find a shop\ndone: 2027-02-02 09:00\n', // closed with its parent
  'projects/music/strings/size.yaml': 'title: Ask the size\ndone: 2027-02-01 09:00\n', // closed before it
  'archive/2027/projects/music/songs/old.yaml': 'title: Old song\ndone: 2027-01-05 10:00\n',
  'archive/2026/projects/music/songs/before.yaml': 'title: Before the goal\ndone: 2026-12-31 10:00\n',
  'projects/music/practice.yaml': 'title: Practice\naim: 5x/week\n',
  'projects/music/tune.yaml': 'title: Tune the piano\ndue: 2027-03-01\nrepeat: every month\nticks:\n  2026-12-01: 2026-12-01 08:00\n  2027-01-01: 2027-01-07 08:00\n',
  'plan/2027-02-W1.yaml': 'mon:\n  - music/practice done 18:40\n  - music/practice done 20:00\n  - Free text done 10:00\ntue:\n  - music/practice skipped ill\n',
  'plan/2027-01.yaml': 'goals: [songs]\n',
  'goals/songs.yaml': goal('Songs', 'links: ["[[projects/music]]", "[[projects/music/songs]]", "[[projects/music/songs/chords]]"]\nprogress:\n  - 2026-12-20 ✓ Before it all\ncomments:\n  - Alex, 2027-02-03 19:30: "A note"\n'),
};
const MUSIC_MARKS = ['12-20 ✓ Before it all', '01-05 ✓ Old song', '01-07 ✓ Tune the piano', '02-01 ✓ Practice', '02-01 ✓ Ask the size', '02-01 ✓ Practice', '02-02 ✓ Buy strings', '02-06 ✓ Prepare the chords'];

test('marks: tasks, archive, ticks and routines, each once, from the goal\'s first day', async t => {
  const { marks, open, s, valid } = await setup(t, MUSIC);
  valid();
  // January's order: size at 09:00 lies between the two practices only by time
  assert.deepEqual((await marks('songs')).toSorted(), MUSIC_MARKS.toSorted());
  const g = await goals.goalOut(s, 'songs', 'Alex', '2027-02');
  assert.deepEqual(g.total, { progress: 8, result: 0, since: '2026-12-20' });
  assert.deepEqual(g.before, { progress: 3, result: 0, from: '2026-12-20', to: '2027-01-07' }); // seen from February
  assert.deepEqual([g.scale, g.period, g.carried?.label, g.focus], ['month', '2027-02', 'January', true]);
  const last = await goals.goalOut(s, 'songs', 'Alex'); // nothing chosen for February: still January's
  assert.deepEqual([last.period, last.carried, last.focus, last.after], ['2027-01', null, true, { progress: 5, result: 0 }]);
  assert.deepEqual(g.history.map(h => [h.label, h.records.length]), [['February', 6], ['January', 2], ['December 2026', 1]]);
  assert.equal(g.history[0]!.records.find(r => r.text === 'Prepare the chords')!.task!.project, 'Songs');
  assert.deepEqual(g.links.map(l => [l.kind, l.title, l.done]), [['project', 'Music', false], ['project', 'Songs', false], ['task', 'Prepare the chords', true]]);
  const ids = g.history.flatMap(h => h.records.map(r => r.id));
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes('2027-02-03T19:30') && ids.includes('2027-02-06T10:00~projects/music/songs/chords'));
  // Undoing a task takes its mark away.
  await s.change('undo', me, (tx, d) => engine.reopenTask(tx, d, 'projects/music/songs/chords'));
  assert.ok(!(await marks('songs')).some(m => m.includes('chords')));
});

test('marks stay after archiving, a rename and a delete of the project, and leave with a deleted task', async t => {
  const { marks, s, read, valid } = await setup(t, MUSIC);
  const same = async (what: string) => assert.deepEqual((await marks('songs')).toSorted(), MUSIC_MARKS.toSorted(), what);
  await s.change('archive', me, (tx, d) => engine.archiveDone(tx, d, 0));
  assert.match(read('goals/songs.yaml'), /\[\[archive\/2027\/projects\/music\/songs\/chords\]\]/);
  await same('archived');
  await s.change('rename', me, (tx, d) => engine.updateProject(tx, d, 'projects/music', { title: 'Band' }));
  assert.match(read('goals/songs.yaml'), /\[\[projects\/band\]\]/);
  await same('renamed');
  await s.change('delete', me, (tx, d) => engine.deleteProject(tx, d, 'projects/band'));
  await same('deleted project');
  valid();
  const { s: s2, marks: m2 } = await setupAgain(t);
  await s2.change('delete task', me, (tx, d) => engine.deleteTask(tx, d, 'projects/music/practice'));
  assert.ok(!(await m2('songs')).some(m => m.includes('Practice')));
  async function setupAgain(t: TestContext) { t.mock.timers.reset(); return setup(t, MUSIC); }
});

test('a result goes one step up as progress, not two; raising a task; editing records', async t => {
  const { s, marks, open, read } = await setup(t, {
    'projects/music/project.yaml': 'title: Music\n',
    'projects/music/gig.yaml': 'title: First gig\ndone: 2027-02-08 20:00\n',
    'plan/2027-02-W2.yaml': 'goals: [drummer]\n', 'plan/2027-02.yaml': 'goals: [songs]\n', 'plan/2027.yaml': 'goals: [band]\n',
    'goals/drummer.yaml': goal('Drummer', 'for: [songs]\n'), 'goals/songs.yaml': goal('Songs', 'for: [band]\nlinks: ["[[projects/music]]"]\n'), 'goals/band.yaml': goal('Band'),
  });
  const mark = (ref: string, m: Omit<Parameters<typeof goals.addMark>[3], 'author'>) => s.change('mark', me, (tx, d) => goals.addMark(tx, d, ref, { author: 'Alex', ...m }, nowStamp(d)));
  await mark('drummer', { kind: 'result', text: 'agreed the list' });
  assert.deepEqual([await marks('drummer'), await marks('songs'), await marks('band')], [['02-10 ★ agreed the list'], ['02-08 ✓ First gig', '02-10 ✓ Drummer: agreed the list'], []]);
  const songs = await open('songs');
  assert.equal(songs.history[0]!.records[0]!.goal!.label, 'W2 Feb');
  assert.deepEqual((await open('band')).lastMove, { goal: { id: 'goals/songs', title: 'Songs', period: '2027-02', label: 'February' }, date: '2027-02-10' });
  assert.equal(songs.lastMove, null); // the drummer's last move is this goal's own mark
  // raise: replaces the task's ✓; removing it brings the ✓ back
  await mark('songs', { kind: 'result', raise: '2027-02-08T20:00~projects/music/gig' });
  assert.match(read('goals/songs.yaml'), /  - 2027-02-08 20:00 ★ \[\[projects\/music\/gig\]\] First gig/);
  assert.deepEqual(await marks('songs'), ['02-08 ★ First gig', '02-10 ✓ Drummer: agreed the list']);
  assert.deepEqual(await marks('band'), ['02-08 ✓ Songs: First gig']);
  await s.change('archive', me, (tx, d) => engine.archiveDone(tx, d, 0));
  assert.deepEqual(await marks('songs'), ['02-08 ★ First gig', '02-10 ✓ Drummer: agreed the list']);
  await s.change('x', me, (tx, d) => goals.removeMark(tx, d, 'songs', '2027-02-08T20:00', 'Alex'));
  assert.deepEqual((await marks('songs'))[0], '02-08 ✓ First gig');
  // records: a past day goes to its place, without a time; two of one time get a number; future ones are refused
  await mark('band', { kind: 'progress', text: 'Two', at: '2027-02-01' });
  await mark('band', { kind: 'note', text: 'Three', at: '2027-02-01' });
  await mark('band', { kind: 'progress', text: 'One', at: '2027-01-30' });
  assert.deepEqual((await open('band')).history.flatMap(h => h.records.map(r => [r.id, r.own])), [['2027-02-01~2', true], ['2027-02-01', true], ['2027-01-30', true]]);
  await s.change('x', me, (tx, d) => goals.editMark(tx, d, 'band', '2027-02-01~2', { kind: 'result', text: 'Three!' }, 'Alex', nowStamp(d)));
  assert.deepEqual(await marks('band'), ['01-30 ✓ One', '02-01 ★ Three!', '02-01 ✓ Two']);
  await assert.rejects(mark('band', { kind: 'progress', text: 'x', at: '2027-02-11' }), /not past yet/);
  await assert.rejects(mark('band', { kind: 'progress', text: 'x', at: '2027-02-30' }), /must be YYYY-MM-DD/);
  await assert.rejects(s.change('x', me, (tx, d) => goals.removeMark(tx, d, 'songs', '2027-02-08T20:00~archive/2027/projects/music/gig', 'Alex')), /comes from a task/);
});

test('results: named in advance, reached, emptied again; found by their words', async t => {
  const { s, marks, open, read, valid } = await setup(t, {
    'projects/music/project.yaml': 'title: Music\n', 'projects/music/gig.yaml': 'title: Gig\ndone: 2027-02-08 20:00\n',
    'plan/2027-02.yaml': 'goals: [songs]\n', 'plan/2027.yaml': 'goals: [band]\n', 'goals/songs.yaml': goal('Songs', 'for: [band]\nlinks: ["[[projects/music]]"]\n'), 'goals/band.yaml': goal('Band'),
  });
  const add = (m: Omit<Parameters<typeof goals.addMark>[3], 'author'>) => s.change('add', me, (tx, d) => goals.addMark(tx, d, 'songs', { author: 'Alex', ...m }, nowStamp(d)));
  const edit = (record: string, m: Parameters<typeof goals.editMark>[4]) => s.change('edit', me, (tx, d) => goals.editMark(tx, d, 'songs', record, m, 'Alex', nowStamp(d)));
  const results = async () => (await open('songs')).results.map(r => [r.text, r.date]);
  await add({ kind: 'result', text: 'First concert', at: null });
  await add({ kind: 'result', text: 'A recording', at: null });
  assert.match(read('goals/songs.yaml'), /results:\n  - ☆ First concert\n  - ☆ A recording\n/);
  // it has not happened: no mark, nothing in the history or in the goal above
  assert.deepEqual([await marks('songs'), await marks('band')], [['02-08 ✓ Gig'], []]);
  assert.equal((await open('songs')).total.result, 0);
  await assert.rejects(add({ kind: 'result', text: 'first  concert', at: null }), /among the results already/);
  await assert.rejects(add({ kind: 'progress', text: 'x', at: null }), /only a result/);
  await assert.rejects(edit('☆ A recording', { kind: 'progress' }), /only a result/);
  // reworded, reached, one step up; emptied again
  await edit('☆ A recording', { text: 'A recording we like' });
  await edit('a recording we like', { at: '2027-02-09', text: 'We recorded two songs' });
  assert.deepEqual(await results(), [['First concert', null], ['We recorded two songs', '2027-02-09']]);
  assert.deepEqual(await marks('band'), ['02-09 ✓ Songs: We recorded two songs']);
  await edit('2027-02-09', { at: null });
  assert.deepEqual([await results(), await marks('band')], [[['We recorded two songs', null], ['First concert', null]], []]);
  // recorded with the same words, also from a task: the open one is filled, not doubled; emptied, the task has its own mark back
  await add({ kind: 'result', text: 'First concert', raise: '2027-02-08T20:00~projects/music/gig' });
  assert.deepEqual(await marks('songs'), ['02-08 ★ First concert']);
  assert.match(read('goals/songs.yaml'), /- 2027-02-08 20:00 ★ \[\[projects\/music\/gig\]\] First concert\n  - ☆ We recorded/);
  await edit('2027-02-08T20:00', { at: null });
  assert.deepEqual(await marks('songs'), ['02-08 ✓ Gig']);
  await s.change('x', me, (tx, d) => goals.removeMark(tx, d, 'songs', '☆ First concert', 'Alex'));
  assert.deepEqual(await results(), [['We recorded two songs', null]]);
  valid();
});

test('periods: carried goals, a skipped period, keep and planned; weeks look back four', async t => {
  const { s, plan, read, valid } = await setup(t, {
    'plan/2026-12.yaml': 'planned: 2026-12-01\ngoals: [a, b]\n', 'plan/2026-11.yaml': 'goals: [let-go]\n', 'plan/2027-01-W2.yaml': 'goals: [near]\n', 'plan/2027-01-W1.yaml': 'goals: [far]\n',
    'goals/a.yaml': goal('A'), 'goals/b.yaml': goal('B'), 'goals/c.yaml': goal('C'), 'goals/let-go.yaml': goal('Let go'), 'goals/near.yaml': goal('Near'), 'goals/far.yaml': goal('Far'),
  });
  const month = async (p = '2027-02') => shown(await goals.periodOut(s, p));
  assert.deepEqual(await month(), ['A < December 2026', 'B < December 2026']); // January was skipped
  assert.deepEqual(shown(await goals.periodOut(s, '2027-02-W2')), []); // five weeks back is too far
  assert.deepEqual(shown(await goals.periodOut(s, '2027-02-W1')), ['Near < W2 Jan']);
  await plan('2027-02', { op: 'focus', goal: 'goals/b' }, { op: 'focus', goal: 'c', index: 0 });
  assert.deepEqual(await month(), ['C', 'B', 'A < December 2026']);
  await assert.rejects(plan('2027-02', { op: 'unfocus', goal: 'a' }), /only carried from 2026-12/);
  assert.deepEqual(await month('2027-03'), ['C < February', 'B < February', 'A < December 2026']); // the next one, filled ahead
  await plan('2027-02', { op: 'set', planned: true, review: 'Quiet month.' });
  assert.equal(read('plan/2027-02.yaml'), 'planned: 2027-02-10\ngoals: [c, b]\nreview: Quiet month.\n');
  assert.deepEqual(await month(), ['C', 'B']);
  assert.deepEqual(await month('2027-03'), ['C < February', 'B < February']); // A was let go
  assert.deepEqual((await goals.goalsPage(s, '2027-02')).earlier.map(g => g.title), ['A', 'Let go']);
  await plan('2027-03', { op: 'keep_all' }, { op: 'unfocus', goal: 'c' }, { op: 'set', planned: true });
  assert.deepEqual(await month('2027-03'), ['B']);
  await assert.rejects(plan('2027-01', { op: 'focus', goal: 'c' }), /has ended/);
  await plan('2027-01', { op: 'set', review: 'Skipped it.' }); // notes on a past one can be written
  valid();
});

test('scales: a goal has one; moving it keeps the past', async t => {
  const { s, plan, open } = await setup(t, {
    'plan/2027-01.yaml': 'goals: [flat]\n', 'plan/2027-02.yaml': 'goals: [flat, x]\n', 'goals/flat.yaml': goal('Flat', 'progress:\n  - 2027-01-10 ✓ Shelves\n'), 'goals/x.yaml': goal('X'),
  });
  await assert.rejects(plan('2027-02-W2', { op: 'focus', goal: 'flat' }), /scale "month".*rescale/);
  await plan('2027-02-W2', { op: 'focus', goal: 'flat', rescale: true }, { op: 'focus', goal: 'x', rescale: true });
  assert.deepEqual([shown(await goals.periodOut(s, '2027-02')), shown(await goals.periodOut(s, '2027-02-W2')), shown(await goals.periodOut(s, '2027-01'))], [[], ['Flat', 'X'], ['Flat']]);
  const g = await open('flat');
  assert.deepEqual([g.scale, g.before.progress], ['week', 1]);
  const page = await goals.goalsPage(s, '2027-02-W2');
  assert.deepEqual([page.when, page.previous, page.next, page.periods.map(p => p.period)], ['current', '2027-02-W1', '2027-02-W3', ['2027-02-W2', '2027-02', '2027-winter', '2027', 'life']]);
  assert.deepEqual((await goals.goalsPage(s, '2026-12-W2')).periods.map(p => p.period), ['2026-12-W2', '2026-12', '2027-winter', '2026', 'life']);
});

test('names: a rename and a delete reach every list; loops and unknown names are refused', async t => {
  const { s, read, valid, dir } = await setup(t, {
    'projects/home/project.yaml': 'title: Home\n',
    'plan/2027-02.yaml': 'goals: [flat, b]\n', 'plan/2027-01.yaml': 'goals: [flat]\n', 'goals/flat.yaml': goal('Flat'), 'goals/b.yaml': goal('B', 'vision: See [[goals/flat]]\nfor: [flat]\n'),
  });
  const update = (ref: string, p: goals.GoalPatch) => s.change('x', me, (tx, d) => goals.updateGoal(tx, d, ref, p, nowStamp(d)));
  assert.equal(await update('flat', { title: 'A tidy flat', links: ['[[projects/home]]'] }), 'goals/a-tidy-flat');
  assert.equal(read('goals/b.yaml'), 'title: B\nvision: See [[goals/a-tidy-flat]]\nfor: [a-tidy-flat]\n');
  assert.deepEqual([read('plan/2027-02.yaml'), read('plan/2027-01.yaml')], ['goals: [a-tidy-flat, b]\n', 'goals: [a-tidy-flat]\n']);
  await assert.rejects(update('a-tidy-flat', { for: ['b'] }), /for itself/);
  await assert.rejects(update('b', { for: ['b'] }), /for itself/);
  await assert.rejects(update('b', { for: ['nobody'] }), /No such goal/);
  await assert.rejects(update('b', { links: ['projects/nothing'] }), /No such task, project or event/);
  valid();
  await s.change('x', me, (tx, d) => goals.deleteGoal(tx, d, 'a-tidy-flat', nowStamp(d)));
  assert.deepEqual([read('goals/b.yaml').includes('for:'), read('plan/2027-02.yaml')], [false, 'goals: [b]\n']);
  // written by hand: the validator says what is wrong
  fs.writeFileSync(path.join(dir, 'goals/b.yaml'), 'title: B\nfor: [c, gone]\n');
  fs.writeFileSync(path.join(dir, 'goals/c.yaml'), 'title: C\nfor: [b]\n');
  fs.writeFileSync(path.join(dir, 'plan/2027.yaml'), 'goals: [nobody]\n');
  const errors = validateSpace(dir).filter(x => !x.warning).map(x => x.text).join('\n');
  for (const re of [/goals\/b\.yaml: for: no such goal: gone/, /goals\/b\.yaml: for: the goal is for itself/, /goals\/c\.yaml: for: the goal is for itself/, /plan\/2027\.yaml: goals: no such goal: nobody/]) assert.match(errors, re);
  await s.load();
  await goals.goalsPage(s, '2027'); // a loop on the disk does not hang the page
  assert.equal((await goals.goalOut(s, 'b', 'Alex')).title, 'B');
});

test('a whole review through the MCP tools alone', async t => {
  const { s, user, commits, read, valid } = await setup(t, {
    'projects/music/project.yaml': 'title: Music\n', 'projects/music/chords.yaml': 'title: Chords\ndone: 2027-01-20 10:00\n',
    'plan/2027-01.yaml': 'planned: 2027-01-01\ngoals: [songs, storage]\n', 'plan/2027.yaml': 'goals: [band]\n',
    'goals/songs.yaml': goal('Songs', 'for: [band]\nlinks: ["[[projects/music]]"]\n'), 'goals/storage.yaml': goal('Storage room'), 'goals/band.yaml': goal('Play in a band'),
  });
  const rpc = createMcp({ api: inProcessApi(router, user) });
  const raw = async (name: string, args: object) => (await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { space: 'a', ...args } } }) as unknown as { result: unknown }).result as { isError?: boolean; content: { text: string }[] };
  const call = async (name: string, args: object) => { const r = await raw(name, args); assert.ok(!r.isError, r.content[0]!.text); return JSON.parse(r.content[0]!.text); };
  const refused = async (name: string, args: object, re: RegExp) => { const r = await raw(name, args); assert.ok(r.isError); assert.match(r.content[0]!.text, re); };

  assert.deepEqual((await call('dodo_overview', {})).spaces[0].goals, ['week', 'month', 'season', 'year']);
  // look back at January
  const now = await call('dodo_goals_get', { scale: 'month' });
  assert.deepEqual([now.period, now.dates, now.previous_period, now.goals.map((g: { carried_from: string }) => !!g.carried_from)], ['2027-02', '2027-02-01 to 2027-02-28', '2027-01', [true, true]]);
  const january = await call('dodo_goals_get', { period: now.previous_period });
  assert.deepEqual(january.goals.map((g: { title: string; in_period: object }) => [g.title, g.in_period]), [['Songs', { progress: 1, results: 0 }], ['Storage room', { progress: 0, results: 0 }]]);
  assert.deepEqual(january.larger.map((x: { label: string }) => x.label), ['2027']);
  const record = january.goals[0].marks[0];
  assert.deepEqual([record.text, record.task, record.date], ['Chords', 'projects/music/chords', '2027-01-20 10:00']);
  // it was a result; and something happened outside dodo
  const songs = await call('dodo_goal_mark', { goal: 'goals/songs', raise: record.record, text: 'Five songs ready' });
  assert.deepEqual([songs.total.results, songs.history[0].records[0].text], [1, 'Five songs ready']);
  const added = await call('dodo_goal_mark', { goal: 'goals/storage', text: 'Two boxes out', date: '2027-01-15' });
  const id = added.history[0].records[0].record;
  await call('dodo_goal_mark', { goal: 'goals/storage', record: id, text: 'Three boxes out' });
  assert.equal((await call('dodo_goal_mark', { goal: 'goals/storage', record: id, remove: true })).history, undefined);
  assert.equal((await call('dodo_goal_get', { goal: 'goals/band' })).history[0].records[0].text, 'Songs: Five songs ready');
  // a result named in advance, then reached: the same record
  const named = await call('dodo_goal_mark', { goal: 'goals/storage', reached: false, text: 'The room is empty' });
  assert.deepEqual([named.results, named.total.results], [[{ record: '☆ The room is empty', text: 'The room is empty', reached: false }], 0]);
  const met = await call('dodo_goal_mark', { goal: 'goals/storage', record: named.results[0].record, reached: true });
  assert.deepEqual([met.results.map((r: { reached: boolean; date: string }) => [r.reached, r.date]), met.total.results], [[[true, '2027-02-10']], 1]);
  await call('dodo_goal_mark', { goal: 'goals/storage', record: met.results[0].record, reached: false });
  await refused('dodo_goal_mark', { goal: 'goals/storage', reached: false, text: 'x', date: '2027-02-01' }, /has no date/);
  // choose for February: keep one, let one go, add one, write the notes
  const before = commits();
  const ops = [{ op: 'focus', goal: 'goals/songs' }, { op: 'set', planned: true, notes: 'Less at once.' }];
  const dry = await call('dodo_goals_plan', { scale: 'month', ops, dry_run: true });
  assert.deepEqual([dry.dry_run, dry.goals.map((g: { title: string }) => g.title), commits() - before], [true, ['Songs'], 0]);
  await call('dodo_goals_plan', { scale: 'month', ops });
  assert.equal(commits() - before, 1);
  const added2 = await call('dodo_goal_save', { title: 'Play with the drummer', for: ['goals/songs'], scale: 'week', vision: 'Saturday' });
  assert.deepEqual([added2.id, added2.period, added2.for[0].title], ['goals/play-with-the-drummer', '2027-02-W2', 'Songs']);
  const task = await call('dodo_create_task', { title: 'Call the drummer', project: 'projects/music', goal: added2.id });
  assert.deepEqual((await call('dodo_goal_get', { goal: added2.id })).links, [{ id: task.id, kind: 'task', title: 'Call the drummer' }]);
  assert.equal(commits() - before, 3); // the task and its link are one commit
  const after = await call('dodo_goals_get', { scale: 'month' });
  assert.deepEqual([after.goals.map((g: { title: string }) => g.title), after.notes_on_period, after.earlier.map((g: { title: string }) => g.title)], [['Songs'], 'Less at once.', ['Storage room']]);
  assert.match(read('plan/2027-02.yaml'), /^planned: 2027-02-10\ngoals: \[songs\]/);
  const renamed = await call('dodo_goal_save', { goal: added2.id, title: 'Meet the drummer', links: null });
  assert.deepEqual([renamed.id, renamed.links], ['goals/meet-the-drummer', undefined]);
  await call('dodo_goal_delete', { goal: renamed.id });
  // errors say what to do
  await refused('dodo_goals_get', { period: '2027-W05' }, /named by its Sunday, like 2027-01-W1/);
  await refused('dodo_goal_mark', { goal: 'goals/songs' }, /what happened/);
  await refused('dodo_goals_plan', { scale: 'week', ops: [{ op: 'focus', goal: 'goals/songs' }] }, /rescale: true/);
  await refused('dodo_goal_save', { title: 'x' }, /needs its scale/);
  await refused('dodo_goal_get', { goal: 'goals/nope' }, /No such goal/);
  assert.match((await raw('dodo_guide', { topic: 'goals' })).content[0]!.text, /Facts, not plans/);
  valid();
  s.data.space.goals = [];
  await refused('dodo_goals_get', {}, /no goals: add/);
});

test('a life goal: marks of the season by the goal they came from, and the goals that gave none', async t => {
  const x = await setup(t, {
    'goals/healthy.yaml': goal('Healthy', 'progress:\n  - 2026-11-20 09:00 ✓ Autumn walk\n  - 2027-02-01 09:00 ✓ Slept well\n'),
    'goals/move.yaml': goal('Move', 'for: [healthy]\nresults:\n  - 2027-01-10 09:00 ★ Ran 5 km\nprogress:\n  - 2027-01-11 09:00 ✓ Walked\n'),
    'goals/sleep.yaml': goal('Sleep', 'for: [healthy]\n'), 'goals/old.yaml': goal('Old', 'for: [healthy]\n'),
    'goals/ahead.yaml': goal('Ahead', 'for: [healthy]\n'), 'plan/2027-03.yaml': 'goals: [ahead]\n',
    'plan/life.yaml': 'goals: [healthy]\n', 'plan/2027.yaml': 'goals: [move, sleep]\n', 'plan/2026.yaml': 'planned: 2026-01-01\ngoals: [old]\n', 'plan/2027-02.yaml': 'planned: 2027-02-01\n',
  });
  x.valid();
  const card = (await goals.goalsPage(x.s, '2027-02')).periods.at(-1)!.goals[0]!;
  assert.deepEqual([card.season!.period, card.before.progress], ['2027-winter', 1]);
  assert.deepEqual(card.season!.groups.map(g => [g.goal?.title ?? null, g.marks.map(short)]), [['Move', ['01-10 ✓ Move: Ran 5 km']], [null, ['02-01 ✓ Slept well']]]);
  assert.deepEqual(card.season!.quiet.map(g => g.title), ['Ahead', 'Old', 'Sleep']); // also one chosen for a period still ahead
  assert.deepEqual((await goals.goalsPage(x.s, '2026-11')).periods.at(-1)!.goals[0]!.season!.groups.map(g => g.marks.map(short)), [['11-20 ✓ Autumn walk']]); // a past page: that season
});

test('ticks: one mark per occurrence, on the day it was done; undo; archived, deleted, raised, ended', async t => {
  const x = await setup(t, {
    'projects/home/project.yaml': 'title: Home\n',
    'projects/home/plants.yaml': 'title: Water the plants\ndue: 2027-02-01\nrepeat: every mon\n',
    'projects/home/meter.yaml': 'title: Meter\ndue: 2027-02-05 10:00\nrepeat: every 5th\nuntil: 2027-02-20\n',
    'plan/2027-02.yaml': 'goals: [flat]\n', 'goals/flat.yaml': goal('Flat', 'links: ["[[projects/home]]", "[[projects/home/plants]]"]\n'),
  });
  const plants = 'projects/home/plants';
  const complete = (p: string, due?: string, past?: string) => x.s.change('done', me, (tx, d) => engine.completeTask(tx, d, p, due, past));
  const reopen = (p: string, due?: string) => x.s.change('undo', me, (tx, d) => engine.reopenTask(tx, d, p, due));
  const records = async () => (await x.open('flat')).history.flatMap(h => h.records).map(r => [r.text, r.date, r.occurrence]);
  // two occurrences ticked on one day: two marks. (The next date is after today, so the second is made by hand.)
  await complete(plants);
  assert.deepEqual(await records(), [['Water the plants', '2027-02-10', '2027-02-01']]);
  await complete(plants, '2027-01-25', '2027-02-10 11:00');
  assert.equal((await records()).length, 2);
  assert.equal(new Set((await x.open('flat')).history[0]!.records.map(r => r.id)).size, 2);
  // tick, undo, tick again: one tick, one mark
  await reopen(plants, '2027-02-01');
  assert.equal(engine.taskAt(x.s.data, plants)!.due, '2027-02-01');
  await complete(plants, '2027-02-01');
  assert.deepEqual([(await records()).length, engine.taskAt(x.s.data, plants)!.ticks.length], [2, 2]);
  // raising one of two marks of a day leaves the other
  const id = (await x.open('flat')).history[0]!.records.find(r => r.occurrence === '2027-01-25')!.id;
  await x.s.change('raise', me, (tx, d) => goals.addMark(tx, d, 'flat', { author: 'Alex', kind: 'result', raise: id }, nowStamp(d)));
  assert.deepEqual((await x.marks('flat')).toSorted(), ['02-10 ★ Water the plants', '02-10 ✓ Water the plants']);
  // the last occurrence before until: done and ticked, one mark; taking it back opens it again
  await complete('projects/home/meter');
  const meter = () => engine.taskAt(x.s.data, 'projects/home/meter')!;
  assert.deepEqual([!!meter().done, meter().ticks.map(y => y.due)], [true, ['2027-02-05T10:00']]);
  assert.equal((await x.marks('flat')).filter(m => m.includes('Meter')).length, 1);
  await reopen('projects/home/meter');
  assert.deepEqual([meter().done, meter().ticks, meter().due], [null, [], '2027-02-05T10:00']);
  await complete('projects/home/meter');
  // archived, renamed with its project, and of a deleted project: the marks stay
  await x.s.change('archive', me, (tx, d) => engine.archiveDone(tx, d, 0));
  const all = await x.marks('flat');
  assert.equal(all.length, 3);
  await x.s.change('rename', me, (tx, d) => engine.updateProject(tx, d, 'projects/home', { title: 'Flat' }));
  assert.deepEqual(await x.marks('flat'), all);
  await x.s.change('delete', me, (tx, d) => engine.deleteProject(tx, d, 'projects/flat'));
  assert.deepEqual((await x.marks('flat')).toSorted(), all.toSorted()); // the open task's ticks too
  x.valid();
});

test('ticks through the MCP tools: read, take one back, record one, in a batch', async t => {
  const { s, user } = await setup(t, { 'inbox/plants.yaml': 'title: Plants\ndue: 2027-02-08\nrepeat: every mon\nticks:\n  2027-01-25: 2027-01-25 08:00\n  2027-02-01: 2027-02-02 09:00\n' });
  const rpc = createMcp({ api: inProcessApi(router, user) });
  const raw = async (name: string, args: object) => (await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { space: 'a', id: 'inbox/plants', ...args } } }) as unknown as { result: { isError?: boolean; content: { text: string }[] } }).result;
  const call = async (name: string, args: object = {}) => { const r = await raw(name, args); assert.ok(!r.isError, r.content[0]!.text); return JSON.parse(r.content[0]!.text); };
  assert.deepEqual((await call('dodo_get_task')).ticks, { count: 2, last: [{ occurrence: '2027-02-01', done: '2027-02-02 09:00' }, { occurrence: '2027-01-25', done: '2027-01-25 08:00' }] });
  assert.match((await raw('dodo_reopen_task', {})).content[0]!.text, /say which occurrence/);
  const less = await call('dodo_reopen_task', { occurrence: '2027-01-25' });
  assert.deepEqual([less.due, less.ticks.count], ['2027-02-08', 1]); // not the latest: the dates stay
  assert.match((await raw('dodo_reopen_task', { occurrence: '2027-01-25' })).content[0]!.text, /no completed occurrence/);
  assert.equal((await call('dodo_complete_task', { occurrence: '2027-01-25', when: '2027-01-26' })).ticks.last[1].done, '2027-01-26');
  assert.match((await raw('dodo_complete_task', { occurrence: '2027-01-18', when: '2027-02-11' })).content[0]!.text, /future/);
  assert.match((await raw('dodo_complete_task', { occurrence: '2027-02-15' })).content[0]!.text, /still to come/);
  await call('dodo_complete_task');
  assert.deepEqual([s.data.tasks[0]!.due, s.data.tasks[0]!.ticks.length], ['2027-02-15', 3]);
  await call('dodo_apply', { operations: [{ op: 'reopen', id: 'inbox/plants', occurrence: '2027-02-08' }] });
  assert.deepEqual([s.data.tasks[0]!.due, s.data.tasks[0]!.ticks.length], ['2027-02-08', 2]);
});

test('tabs: periods with goals of their own; one that ended stays until the next is chosen', async t => {
  const { s, plan, open } = await setup(t, {
    'plan/2026-12.yaml': 'goals: [a]\n', 'plan/2027-01.yaml': 'goals: [a, b]\n', 'plan/2027-spring.yaml': 'goals: [c]\n', 'plan/2027.yaml': 'goals: []\n', 'plan/life.yaml': 'goals: [d]\n',
    'plan/2027-01-W1.yaml': 'goals: [w]\n', 'goals/w.yaml': goal('W'), // five weeks ago: too far
    'goals/a.yaml': goal('A'), 'goals/b.yaml': goal('B'), 'goals/c.yaml': goal('C'), 'goals/d.yaml': goal('D'),
  });
  const tabs = () => goals.tabsOf(s.data).map(x => `${x.label} (${x.count})`);
  assert.deepEqual(tabs(), ['January (2)', 'Spring (1)', 'Life (1)']);
  assert.deepEqual([goals.openingPeriod(s.data, ''), goals.openingPeriod(s.data, 'life'), goals.openingPeriod(s.data, 'year')], ['2027-01', 'life', '2027-01']);
  assert.deepEqual((await goals.goalsPage(s, '2027-01')).start, { period: '2027-02', label: 'February' });
  assert.equal((await goals.goalsPage(s, '2026-12')).start, null); // an older one is only looked at
  const a = await open('a');
  assert.deepEqual([a.label, a.focus, a.carried], ['January', true, null]);
  await plan('2027-02', { op: 'focus', goal: 'b' }); // chosen: the new period takes over, the other is carried
  assert.deepEqual([tabs()[0], (await open('a')).label, (await open('a')).carried?.label], ['February (1)', 'February', 'January']);
  assert.equal((await goals.goalsPage(s, '2027-01')).start, null);
  await plan('2027-02', { op: 'unfocus', goal: 'b' }, { op: 'set', planned: true }); // finished with none: nothing to show
  assert.deepEqual(tabs(), ['Spring (1)', 'Life (1)']);
});

test('a goal chosen ahead of its period counts from the day it was made', async t => {
  const { marks, open } = await setup(t, {
    'projects/tax/project.yaml': 'title: Tax\n', 'projects/tax/collect.yaml': 'title: Collect\ndone: 2027-02-10 09:00\n', 'projects/tax/older.yaml': 'title: Older\ndone: 2027-02-09 09:00\n',
    'goals/taxes.yaml': goal('Taxes', 'links: ["[[projects/tax]]"]\n'), 'plan/2027-03.yaml': 'goals: [taxes]\n',
  });
  assert.deepEqual(await marks('taxes'), ['02-10 ✓ Collect']);
  assert.equal((await open('taxes')).total.progress, 1);
});
