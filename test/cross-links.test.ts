// Links of a personal goal to tasks, projects and calendar events of other Spaces (server/cross.ts, server/goals.ts): what
// counts, who did it, what the other Space never learns, and links that follow what moves there. "Now" is
// Wednesday 10 February 2027, noon in London.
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
import { planRoutes } from '../server/api/routes/plans.ts';
import { projectRoutes } from '../server/api/routes/projects.ts';
import { stateRoutes } from '../server/api/routes/state.ts';
import { taskRoutes } from '../server/api/routes/tasks.ts';
import { stateOf } from '../server/api/shape.ts';
import { createMcp } from '../mcp/tools.ts';
import { applyCalendar, rawFromIcs } from '../server/calendar.ts';
import { Space } from '../server/store.ts';
import { commitAll, initSpace } from '../scripts/init-space.ts';
import { validateSpace } from '../scripts/validate.ts';
import type { Actor, User } from '../server/types.ts';

const alex = { email: 'alex@example.com', name: 'Alex' } as Actor, sam = { email: 'sam@example.com', name: 'Sam' } as Actor;
const router = createRouter();
for (const add of [goalRoutes, planRoutes, projectRoutes, stateRoutes, taskRoutes]) add(router);

async function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-02-10T12:00:00Z') });
  const env = { ...process.env };
  process.env.GIT_AUTHOR_DATE = process.env.GIT_COMMITTER_DATE = '2027-02-10T12:00:00Z'; // git has its own clock
  t.after(() => { process.env = env; });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-cross-'));
  const make = async (id: string, owner: string, name: string, files: Record<string, string>, more = '') => {
    const dir = path.join(tmp, id);
    initSpace(dir, { name: id, owner, ownerName: name });
    const yaml = path.join(dir, 'space.yaml');
    fs.writeFileSync(yaml, fs.readFileSync(yaml, 'utf8').replace(/^members:\n/m, `members:\n${more}`) + 'goals: [month]\n');
    for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
    commitAll(dir, 'init');
    const s = await new Space({ id, path: dir }).load();
    s.sync.lastPull = Date.now();
    assert.deepEqual(s.problems, []);
    return s;
  };
  const own = await make('alex', 'alex@example.com', 'Alex', {
    'projects/home/project.yaml': 'title: Home\n', 'projects/home/buy-a-tent.yaml': 'title: Buy a tent\n',
    'plan/2027-02.yaml': 'goals: [sekret]\n', 'goals/sekret.yaml': 'title: Sekret\n',
  });
  const family = await make('family', 'alex@example.com', 'Alex', {
    'projects/trips/project.yaml': 'title: Trips\n', 'projects/trips/lake.yaml': 'title: Lake\n', 'projects/trips/walk.yaml': 'title: Walk\ndue: 2027-02-09\nrepeat: every day\n',
    'projects/trips/zoo.yaml': 'title: Zoo\n', 'goals/ours.yaml': 'title: Ours\n', 'plan/2027-02.yaml': 'goals: [ours]\n',
  }, '  - email: sam@example.com\n    name: Sam\n    role: owner\n');
  const sams = await make('sam', 'sam@example.com', 'Sam', { 'projects/x/project.yaml': 'title: X\n' });
  const spaces = [own, family, sams];
  goals.connectSpaces(spaces);
  const as = (a: Actor): User => ({ ...a, client: null, visible: spaces.filter(s => s.roleOf(a.email)).map(s => ({ s, role: 'owner' })) }) as unknown as User;
  const link = (s: Space, id: string, ...links: string[]) => s.change('link', alex, (tx, d) => goals.updateGoal(tx, d, id, { links }, '2027-02-10 12:00'));
  const open = () => goals.goalOut(own, 'sekret', 'Alex');
  const marks = async () => (await open()).history.flatMap(h => h.records).filter(r => r.kind !== 'note').map(r => `${r.kind === 'result' ? '★' : '✓'} ${r.text}${r.by ? ` by ${r.by}` : ''}`).toSorted();
  const file = () => fs.readFileSync(path.join(own.dir, 'goals/sekret.yaml'), 'utf8');
  const done = (s: Space, who: Actor, id: string) => s.change('done', who, (tx, d) => engine.completeTask(tx, d, id));
  /** the whole history of a Space, as anybody with the repo can read it */
  const repo = (s: Space) => execFileSync('git', ['log', '-p', '--all', '--format=%B'], { cwd: s.dir, encoding: 'utf8' });
  return { own, family, sams, as, link, open, marks, file, done, repo };
}

test('work in a shared Space is progress of a personal goal, whoever did it; that Space learns nothing', async t => {
  const { own, family, as, link, open, marks, file, done, repo } = await setup(t);
  await link(own, 'sekret', 'projects/home', 'family:projects/trips');
  assert.match(file(), /\[\[projects\/home\]\]/);
  assert.match(file(), /\[\[family:projects\/trips\|Trips\]\]/);
  assert.deepEqual(await marks(), []);
  await done(own, alex, 'projects/home/buy-a-tent');
  await done(family, sam, 'projects/trips/lake');
  await done(family, alex, 'projects/trips/zoo');
  await done(family, sam, 'projects/trips/walk');
  assert.deepEqual(await marks(), ['✓ Buy a tent', '✓ Lake by Sam', '✓ Walk by Sam', '✓ Zoo']); // the cached history follows the other Space
  const g = await open(), lake = g.history[0]!.records.find(r => r.text === 'Lake')!;
  assert.deepEqual(lake.task, { id: 'projects/trips/lake', projectId: 'projects/trips', project: 'Trips', space: 'family' });
  assert.deepEqual(g.links.map(l => [l.path, l.space, l.kind, l.title]), [['projects/home', undefined, 'project', 'Home'], ['family:projects/trips', 'family', 'project', 'Trips']]);
  // raised, archived: still one mark, and who did the others stays known
  await own.change('raise', alex, (tx, d) => goals.addMark(tx, d, 'sekret', { author: 'Alex', kind: 'result', raise: lake.id, text: 'All together' }, '2027-02-10 12:00'));
  assert.match(file(), /★ \[\[family:projects\/trips\/lake\]\] All together/);
  await family.change('archive', null, (tx, d) => engine.archiveDone(tx, d, -1));
  assert.match(file(), /★ \[\[family:archive\/2027\/projects\/trips\/lake\]\] All together/);
  assert.deepEqual(await marks(), ['★ All together', '✓ Buy a tent', '✓ Walk by Sam', '✓ Zoo']);
  assert.deepEqual(validateSpace(own.dir), []);
  // Sam: nothing in the repo, nothing in any answer
  assert.doesNotMatch(repo(family), /sekret/i);
  const seen = JSON.stringify([as(sam).visible.map(v => stateOf(v.s, 'owner')), await inProcessApi(router, as(sam))('GET /api/goals/:space', '/api/goals/family')]);
  assert.match(seen, /Trips/);
  assert.doesNotMatch(seen, /sekret/i);
});

test('who may link: only a Space of one person, only to Spaces that person is in', async t => {
  const { own, family, link, open, marks, file, done } = await setup(t);
  await assert.rejects(link(family, 'ours', 'alex:projects/home'), /Only a goal in a Space of one person/);
  await assert.rejects(link(own, 'sekret', 'sam:projects/x'), /No such Space, or you are not in it: sam/);
  await assert.rejects(link(own, 'sekret', 'family:projects/nothing'), /No such task, project or event in family/);
  await link(own, 'sekret', 'alex:projects/home'); // its own Space by name
  assert.match(file(), /\[\[projects\/home\]\]/);
  // Written by hand in a shared Space: read as nothing, and the validator says so
  fs.writeFileSync(path.join(family.dir, 'goals/ours.yaml'), 'title: Ours\nlinks: ["[[alex:projects/home|Hidden]]"]\n');
  await family.load();
  await done(own, alex, 'projects/home/buy-a-tent');
  const ours = await goals.goalOut(family, 'ours', 'Sam');
  assert.deepEqual([ours.links[0]!.kind, ours.total.progress], ['missing', 0]);
  assert.match(validateSpace(family.dir).map(x => x.text).join('\n'), /only a Space of one person can link/);
  // Alex leaves the Space: the link stays with its title, the marks go; back again, all is back
  await link(own, 'sekret', 'family:projects/trips');
  await done(family, sam, 'projects/trips/lake');
  assert.deepEqual(await marks(), ['✓ Lake by Sam']);
  const members = family.data.space.members;
  family.data.space.members = members.filter(m => m.name !== 'Alex'); family.version++;
  assert.deepEqual([await marks(), (await open()).links.map(l => [l.kind, l.title])], [[], [['missing', 'Trips']]]);
  await own.change('edit', alex, (tx, d) => goals.updateGoal(tx, d, 'sekret', { vision: 'Still here' }, '2027-02-10 12:00'));
  assert.match(file(), /\[\[family:projects\/trips\|Trips\]\]/);
  family.data.space.members = members; family.version++;
  assert.deepEqual(await marks(), ['✓ Lake by Sam']);
});

test('links follow a rename, a delete of the project and a move between Spaces', async t => {
  const { own, family, as, link, open, marks, file, done, repo } = await setup(t);
  const api = inProcessApi(router, as(alex));
  await link(own, 'sekret', 'family:projects/trips', 'family:projects/trips/zoo', 'projects/home/buy-a-tent');
  await done(family, sam, 'projects/trips/lake');
  await api('PATCH /api/projects/:space/:id', `/api/projects/family/${encodeURIComponent('projects/trips')}`, { name: 'Outings' });
  assert.match(file(), /\[\[family:projects\/outings\|Outings\]\]/);
  assert.match(file(), /\[\[family:projects\/outings\/zoo\|Zoo\]\]/);
  assert.deepEqual(await marks(), ['✓ Lake by Sam']);
  // a private task becomes a shared one, and back
  await api('POST /api/tasks/:space/:id/move', `/api/tasks/alex/${encodeURIComponent('projects/home/buy-a-tent')}/move`, { space: 'family', projectId: 'inbox' });
  assert.match(file(), /\[\[family:inbox\/buy-a-tent\|Buy a tent\]\]/);
  await done(family, sam, (await open()).links[2]!.path.slice('family:'.length));
  assert.deepEqual(await marks(), ['✓ Buy a tent by Sam', '✓ Lake by Sam']);
  await api('POST /api/tasks/:space/:id/move', `/api/tasks/family/${encodeURIComponent('projects/outings/zoo')}/move`, { space: 'alex', projectId: 'projects/home' });
  assert.match(file(), /"?\[\[projects\/home\/zoo\]\]/);
  await family.change('delete', alex, (tx, d) => engine.deleteProject(tx, d, 'projects/outings'));
  assert.deepEqual(await marks(), ['✓ Buy a tent by Sam', '✓ Lake by Sam']);
  assert.equal((await open()).links[0]!.title, 'Outings');
  assert.doesNotMatch(repo(family), /sekret/i);
});

test('a shared goal does not follow a task to a private Space', async t => {
  const { family, as, link } = await setup(t);
  await link(family, 'ours', 'projects/trips/zoo');
  await inProcessApi(router, as(alex))('POST /api/tasks/:space/:id/move', `/api/tasks/family/${encodeURIComponent('projects/trips/zoo')}/move`, { space: 'alex', projectId: 'projects/home' });
  assert.match(fs.readFileSync(path.join(family.dir, 'goals/ours.yaml'), 'utf8'), /\[\[projects\/trips\/zoo\]\]/);
  assert.equal((await goals.goalOut(family, 'ours', 'Sam')).links[0]!.kind, 'missing');
});

test('through the MCP tools: a shared task made for a private goal', async t => {
  const { as, open, marks, family, done, repo } = await setup(t);
  const rpc = createMcp({ api: inProcessApi(router, as(alex)) });
  const call = async (name: string, args: object): Promise<string> => {
    const r = JSON.stringify(await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }));
    assert.doesNotMatch(r, /"isError":true|"error":/, r);
    return r;
  };
  await call('dodo_create_task', { space: 'family', title: 'Museum', goal: 'alex:goals/sekret' });
  assert.deepEqual((await open()).links.map(l => [l.path, l.title]), [['family:inbox/museum', 'Museum']]);
  await done(family, sam, 'inbox/museum');
  assert.deepEqual(await marks(), ['✓ Museum by Sam']);
  assert.match(await call('dodo_goal_get', { space: 'alex', goal: 'goals/sekret' }), /family:inbox\/museum/);
  assert.doesNotMatch(repo(family), /sekret/i);
});

test('a calendar event is linked itself: its check is progress, and the link lives through the sync', async t => {
  const { own, family, as, link, open, marks, file, repo } = await setup(t);
  const cal = { id: 'home', space: 'family', url: 'https://example.com/x.ics' }, today = '2027-02-10';
  const vevent = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'];
  const tennis = [...vevent('UID:tennis@x', 'SUMMARY:Tennis', 'DTSTART;VALUE=DATE:20270201', 'RRULE:FREQ=WEEKLY'),
    ...vevent('UID:tennis@x', 'RECURRENCE-ID;VALUE=DATE:20270208', 'SUMMARY:Tennis later', 'DTSTART;VALUE=DATE:20270209')];
  const walk = (title: string, day: string) => vevent('UID:walk@x', `SUMMARY:${title}`, `DTSTART;VALUE=DATE:${day}`);
  const sync = (on: string, ...events: string[]) => applyCalendar(family, cal, rawFromIcs(['BEGIN:VCALENDAR', ...events, 'END:VCALENDAR'].join('\r\n'), 'Europe/London'), on);
  const E = 'sources/calendar/home', W = `${E}/2027-02-09-walk`, T = `${E}/2027-02-01-tennis`;
  const tick = (who: Actor, list: 'tue', what: string, op: 'done' | 'undo' = 'done') => inProcessApi(router, as(who))('POST /api/plan/:space/:period', '/api/plan/family/2027-02-W1', { ops: [{ op, list, what }] });
  await sync(today, ...tennis, ...walk('Walk', '20270209'));
  await assert.rejects(link(own, 'sekret', `family:${E}/nothing`), /No such task, project or event in family/);
  await link(own, 'sekret', `family:${W}`, `family:${T}`);
  assert.match(file(), /\[\[family:sources\/calendar\/home\/2027-02-09-walk\|Walk\]\]/);
  assert.deepEqual([await marks(), (await open()).links.map(l => [l.kind, l.done])], [[], [['event', false], ['event', false]]]); // its day has passed: that alone counts for nothing
  await tick(sam, 'tue', W);
  await tick(alex, 'tue', `${E}/2027-02-09-tennis-later`); // a moved occurrence of the linked series
  assert.deepEqual(await marks(), ['✓ Tennis later', '✓ Walk by Sam']);
  assert.deepEqual((await open()).links.map(l => l.done), [true, false]);
  await tick(sam, 'tue', W, 'undo');
  assert.deepEqual(await marks(), ['✓ Tennis later']);
  await tick(sam, 'tue', W);
  // retitled in the calendar: the link follows
  await sync(today, ...tennis, ...walk('Long walk', '20270209'));
  assert.match(file(), /\[\[family:sources\/calendar\/home\/2027-02-09-long-walk\|Long walk\]\]/);
  assert.equal((await marks()).filter(m => m.startsWith('✓ Long walk')).length, 1);
  const rec = (await open()).history[0]!.records.find(r => r.text === 'Long walk')!;
  assert.deepEqual([rec.from, rec.event], ['event', { id: `${E}/2027-02-09-long-walk`, space: 'family' }]);
  await own.change('raise', alex, (tx, d) => goals.addMark(tx, d, 'sekret', { author: 'Alex', kind: 'result', raise: rec.id, text: 'All of us' }, '2027-02-10 12:00'));
  assert.deepEqual(await marks(), ['★ All of us', '✓ Tennis later']);
  // deleted from the calendar: what happened stays, with the title last seen
  await sync(today, ...tennis);
  assert.deepEqual(await marks(), ['★ All of us', '✓ Tennis later']);
  assert.deepEqual((await open()).links.map(l => [l.kind, l.title]), [['missing', 'Long walk'], ['event', 'Tennis']]);
  assert.deepEqual(validateSpace(own.dir), []);
  assert.doesNotMatch(repo(family), /sekret/i);
});

test('a past event that only a private goal links to is not cleared; a shared goal links to events of its own Space', async t => {
  const { own, family, link, marks } = await setup(t);
  const cal = { id: 'home', space: 'family', url: 'https://example.com/x.ics' };
  const ics = (...names: string[]) => rawFromIcs(['BEGIN:VCALENDAR', ...names.flatMap(n => ['BEGIN:VEVENT', `UID:${n}@x`, `SUMMARY:${n}`, 'DTSTART;VALUE=DATE:20270209', 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n'), 'Europe/London');
  await applyCalendar(family, cal, ics('Zoo', 'Dentist'), '2027-02-10');
  const zoo = 'sources/calendar/home/2027-02-09-zoo';
  await link(own, 'sekret', `family:${zoo}`);
  assert.equal((await applyCalendar(family, cal, [], '2027-03-10')).cleared, 1);
  assert.deepEqual([...family.data.events.keys()], [zoo]);
  await link(family, 'ours', zoo);
  assert.match(fs.readFileSync(path.join(family.dir, 'goals/ours.yaml'), 'utf8'), /\[\[sources\/calendar\/home\/2027-02-09-zoo\|Zoo\]\]/);
  assert.deepEqual(validateSpace(family.dir), []);
  assert.deepEqual(await marks(), []);
});
