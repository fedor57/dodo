// Repeating tasks: a tick per completed occurrence, in the task's file (server/engine.ts), and the migration
// of the old log/ (scripts/migrate-ticks.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as engine from '../server/engine.ts';
import { parseTask, serializeTask } from '../server/kinds/task.ts';
import { Space } from '../server/store.ts';
import { initSpace, commitAll } from '../scripts/init-space.ts';
import { applyTicks, planTicks } from '../scripts/migrate-ticks.ts';
import { validateSpace } from '../scripts/validate.ts';
import type { Actor } from '../server/types.ts';

const me = { email: 'alex@example.com', name: 'Alex' } as Actor;
async function setup(files: Record<string, string>) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-ticks-')), 'a');
  initSpace(dir, { name: 'T', owner: 'alex@example.com', ownerName: 'Alex' });
  const write = (f: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
  for (const [f, text] of Object.entries(files)) write(f, text);
  commitAll(dir, 'init');
  return { dir, write, commit: () => commitAll(dir, 'step'), read: (f: string) => fs.readFileSync(path.join(dir, f), 'utf8') };
}

test('ticks in a file: the last key, oldest first, once per occurrence; what does not parse is refused', () => {
  const text = 'title: Plants\ndue: 2030-01-21 09:00\nrepeat: every mon 9:00\nmood: good\nticks:\n  2030-01-07 09:00: 2030-01-07 11:08\n  2030-01-14 09:00: 2030-01-15 09:10\n';
  const t = parseTask(text, 'inbox/plants');
  assert.deepEqual(t.ticks, [{ due: '2030-01-07T09:00', at: '2030-01-07 11:08' }, { due: '2030-01-14T09:00', at: '2030-01-15 09:10' }]);
  assert.equal(serializeTask(t), text);
  assert.throws(() => parseTask('title: x\nticks:\n  soon: 2030-01-07\n', 'inbox/x'), /ticks: not a date/);
  assert.throws(() => parseTask('title: x\nticks: [2030-01-07]\n', 'inbox/x'), /ticks/);
});

test('complete and undo: dates move only with the latest occurrence', async () => {
  const { dir, read } = await setup({ 'inbox/plants.yaml': 'title: Plants\ndue: 2030-01-07 09:00\nrepeat: every mon 9:00\ndeadline: 2030-01-09\n' });
  const s = await new Space({ id: 'a', path: dir }).load();
  const id = 'inbox/plants', t = () => engine.taskAt(s.data, id)!;
  const state = () => [t().due, t().deadline, t().ticks.map(x => x.due.slice(8, 10)).join()];
  const complete = (due?: string, past?: string | true) => s.change('done', me, (tx, d) => engine.completeTask(tx, d, id, due, past));
  const undo = (due?: string) => s.change('undo', me, (tx, d) => engine.reopenTask(tx, d, id, due));
  await complete('2030-01-07T09:00');
  await complete('2030-01-07T09:00'); // a double tap
  assert.deepEqual(state(), ['2030-01-14T09:00', '2030-01-16', '07']);
  await complete();
  assert.deepEqual(state(), ['2030-01-21T09:00', '2030-01-23', '07,14']);
  await undo('2030-01-07T09:00'); // not the latest: only the fact goes
  assert.deepEqual(state(), ['2030-01-21T09:00', '2030-01-23', '14']);
  await undo('2030-01-14T09:00');
  await undo('2030-01-14T09:00'); // a second tap
  assert.deepEqual(state(), ['2030-01-14T09:00', '2030-01-16', '']);
  assert.ok(!read('inbox/plants.yaml').includes('ticks'));
  await complete('2030-01-07T09:00', '2030-01-07 10:00');
  assert.deepEqual([state(), t().ticks[0]!.at], [['2030-01-14T09:00', '2030-01-16', '07'], '2030-01-07 10:00']);
  await assert.rejects(undo(), /say which occurrence/);
  // no longer repeating: the ticks stay, a completion is an ordinary one
  await s.change('once', me, (tx, d) => engine.updateTask(tx, d, id, { repeat: null }));
  await complete('2030-01-01');
  assert.ok(t().done);
  assert.equal(t().ticks.length, 1);
  await undo();
  assert.deepEqual([t().done, t().ticks.length], [null, 1]);
  // renamed, archived and back: they travel with the file
  await s.change('rename', me, (tx, d) => engine.updateTask(tx, d, id, { title: 'Green things' }));
  await s.change('done', me, (tx, d) => engine.completeTask(tx, d, 'inbox/green-things'));
  await s.change('archive', me, (tx, d) => engine.archiveDone(tx, d, -1));
  const year = fs.readdirSync(path.join(dir, 'archive'))[0]!;
  const back = await s.change('back', me, (tx, d) => engine.reopenTask(tx, d, `archive/${year}/inbox/green-things`));
  assert.deepEqual([back, engine.taskAt(s.data, back)!.ticks.length], ['inbox/green-things', 1]);
  assert.deepEqual(validateSpace(dir).filter(x => !x.warning), []);
});

test('the migration of log/: the occurrence from git, undone and unexplained lines', async () => {
  const { dir, write, commit, read } = await setup({
    'projects/home/project.yaml': 'title: Home\n',
    'projects/home/plants.yaml': 'title: Plants\ndue: 2030-01-07\nrepeat: every mon\nnotes: |\n  Two lines\n  of notes\n',
    'projects/home/bins.yaml': 'title: Bins\ndue: 2030-01-03 19:00\nrepeat: every thu 19:00\nnotes: The green ones go out every other week, see the leaflet\n',
    'projects/home/gone.yaml': 'title: Gone\ndue: 2030-01-01\nrepeat: every day\n',
  });
  let log = '';
  const plants = (due: string) => write('projects/home/plants.yaml', read('projects/home/plants.yaml').replace(/^due: .*$/m, `due: ${due}`));
  const line = (at: string, task: string) => { log += `- ${at} [[${task}]] Title\n`; write('log/2030-01.md', log); };
  const tick = (at: string, due: string) => { plants(due); line(at, 'projects/home/plants'); commit(); };
  tick('2030-01-07 11:00', '2030-01-14'); plants('2030-01-07'); commit(); // ticked, undone,
  tick('2030-01-08 12:00', '2030-01-14'); // ticked again: this one counts
  tick('2030-01-14 08:00', '2030-01-21');
  tick('2030-01-14 08:01', '2030-01-28'); // a double tap, put back in two steps
  plants('2030-01-20'); commit(); plants('2030-01-21'); commit();
  write('projects/home/bins.yaml', read('projects/home/bins.yaml').replace('2030-01-03', '2030-01-10')); line('2030-01-03 19:30', 'projects/home/bins'); commit();
  write('projects/home/gone.yaml', read('projects/home/gone.yaml').replace('2030-01-01', '2030-01-02')); line('2030-01-01 09:00', 'projects/home/gone'); commit();
  line('2030-01-15 09:00', 'projects/home/plants'); commit(); // a line without a change of the task
  // bins: renamed, then archived; the links in the log follow, as dodo does it
  const s = await new Space({ id: 'a', path: dir }).load();
  await s.change('rename', me, (tx, d) => engine.updateTask(tx, d, 'projects/home/bins', { title: 'Rubbish' }));
  await s.change('end', me, (tx, d) => engine.updateTask(tx, d, 'projects/home/rubbish', { repeat: null }));
  await s.change('done', me, (tx, d) => engine.completeTask(tx, d, 'projects/home/rubbish'));
  await s.change('archive', me, (tx, d) => engine.archiveDone(tx, d, -1));
  await s.change('delete', me, (tx, d) => engine.deleteTask(tx, d, 'projects/home/gone'));
  const year = fs.readdirSync(path.join(dir, 'archive'))[0]!, rubbish = `archive/${year}/projects/home/rubbish`;

  const m = planTicks(dir);
  assert.deepEqual([...m.ticks], [
    ['projects/home/plants', [{ due: '2030-01-07', at: '2030-01-08 12:00' }, { due: '2030-01-14', at: '2030-01-14 08:00' }]],
    [rubbish, [{ due: '2030-01-03T19:00', at: '2030-01-03 19:30' }]],
  ]);
  assert.deepEqual(m.undone.map(l => l.slice(2, 18)), ['2030-01-07 11:00', '2030-01-14 08:01']);
  assert.deepEqual(m.unknown.map(x => x.why), ['the task is gone', 'the commit that added the line did not change the task']);
  const before = read('projects/home/plants.yaml');
  applyTicks(dir, m);
  assert.equal(read('projects/home/plants.yaml'), `${before}ticks:\n  2030-01-07: 2030-01-08 12:00\n  2030-01-14: 2030-01-14 08:00\n`);
  assert.match(read(`${rubbish}.yaml`), /ticks:\n {2}2030-01-03 19:00: 2030-01-03 19:30\n$/);
  assert.ok(!fs.existsSync(path.join(dir, 'log')));
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }), '');
  assert.equal(planTicks(dir).ticks.size, 0); // a second run has nothing to do
  assert.deepEqual(validateSpace(dir).filter(x => !x.warning), []);
});
