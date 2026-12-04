// Plan lines, plan files and announcements (docs/items-and-plan.md §6, §8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePlanLine, formatPlanLine, parseAnnouncement, formatAnnouncement, fullStamp, isBad, linkTarget, linkName, type PlanLine } from '../shared/lines.ts';
import { parsePlan, serializePlan } from '../server/kinds/plan.ts';
import { parseAnnouncements, serializeAnnouncements, expiresAt } from '../server/kinds/announcements.ts';
import { rewritePlanTargets } from '../server/store.ts';

const ctx = { slots: ['morning', 'after-school', 'evening'], members: ['Alex', 'Sam', 'Ella', 'Max'] };
const line = (s: string) => parsePlanLine(s, ctx) as PlanLine;

test('plan line: a link with every modifier', () => {
  const l = line('music/piano-practice @evening +Ella 40m ! done 18:40 -- with the metronome');
  assert.deepEqual(l, {
    what: 'music/piano-practice', link: true, at: 'evening', who: ['Ella'], effort: '40m', key: true,
    done: '18:40', skipped: null, note: 'with the metronome',
  });
  assert.equal(formatPlanLine(l), 'music/piano-practice @evening +Ella 40m ! done 18:40 -- with the metronome');
});

test('plan line: modifiers in any order at the end, free text before them', () => {
  const l = line('Grandma arrives @18:00 ! -- train from York');
  assert.equal(l.what, 'Grandma arrives');
  assert.equal(l.link, false);
  assert.equal(l.at, '18:00');
  assert.ok(l.key);
  assert.equal(line('music/piano-practice @evening done 18:40 40m').done, '18:40');
  assert.equal(line('Buy a cake for Grandma +Sam').what, 'Buy a cake for Grandma');
  assert.equal(line('Take your pass!').what, 'Take your pass!'); // "!" is a key mark only as its own word
  assert.equal(line('Get it done').what, 'Get it done'); // "done" needs a stamp
  assert.equal(line('@evening').what, '@evening'); // one word is always the thing itself
  assert.equal(line('mon @9:30').at, '09:30');
});

test('plan line: skipped, with or without a reason; goals done on a date', () => {
  const l = line('home/groceries +Alex skipped: Ocado delivery tomorrow');
  assert.equal(l.skipped, 'Ocado delivery tomorrow');
  assert.equal(formatPlanLine(l), 'home/groceries +Alex skipped Ocado delivery tomorrow');
  assert.equal(line('music/piano-lesson skipped').skipped, '');
  assert.equal(line('music/piano-lesson skipped -- half term').note, 'half term');
  assert.equal(line('Pay council tax done 12-01').done, '12-01');
});

test('plan line: lines that try the syntax and get it wrong are bad, with the text kept', () => {
  for (const [s, why] of [
    ['music/piano @evning', /unknown slot/],
    ['music/piano @25:00', /not a time/],
    ['music/piano +Bob', /not a member/],
    ['music/piano done 25:99', /done needs/],
    ['music/piano @evening @morning', /two places/],
    ['', /empty/],
  ] as const) {
    const r = parsePlanLine(s, ctx);
    assert.ok(isBad(r), s);
    assert.match(r.bad, why);
    assert.equal(r.raw, s);
  }
  assert.ok(!isBad(parsePlanLine('music/piano @evning'))); // without a context any slot name goes
});

test('plan line: link targets', () => {
  assert.equal(linkTarget('music/piano'), 'projects/music/piano');
  assert.equal(linkTarget('inbox/x'), 'inbox/x');
  assert.equal(linkTarget('sources/classroom/a'), 'sources/classroom/a');
  assert.equal(linkName('projects/music/piano'), 'music/piano');
});

const WEEK = `status: planned
note: Grandma stays Fri-Sun.
mon:
  - music/piano-practice @evening done 18:40 40m
  - home/groceries +Alex skipped: Ocado delivery tomorrow
  - music/piano @evning
fri:
  - Grandma arrives @18:00 ! -- train from York
todo:
  - Draft the board spec
done:
  - Pay council tax done 12-01
`;

test('plan file: round trip; unreadable lines move to comments when dodo writes it', () => {
  const p = parsePlan(WEEK, '2026-W49', ctx);
  assert.equal(p.status, 'planned');
  assert.equal(p.days.mon!.length, 3);
  assert.ok(isBad(p.days.mon![2]!));
  assert.equal(p.todo.length, 1);
  assert.equal(serializePlan(p, '2026-12-04 10:00'), `status: planned
note: Grandma stays Fri-Sun.
mon:
  - music/piano-practice @evening 40m done 18:40
  - home/groceries +Alex skipped Ocado delivery tomorrow
fri:
  - Grandma arrives @18:00 ! -- train from York
todo:
  - Draft the board spec
done:
  - Pay council tax done 12-01
comments:
  - dodo, 2026-12-04 10:00: "could not read a line in mon (unknown slot @evning (slots: morning, after-school, evening)): music/piano @evning"
`);
  const again = parsePlan(serializePlan(p, '2026-12-04 10:00'), '2026-W49', ctx);
  assert.equal(again.comments.length, 1);
  assert.match(again.comments[0]!.text, /music\/piano @evning$/);
  assert.throws(() => parsePlan('', 'week-49'), /not a plan period/);
});

test('plan file: moving an item rewrites its lines', () => {
  const text = 'mon:\n  - music/piano @evening\n  - music/piano-lesson\n  - "music/piano skipped: ill"\n  - Play music/piano\n';
  assert.equal(rewritePlanTargets(text, 'music/piano', 'hobbies/piano'),
    'mon:\n  - hobbies/piano @evening\n  - music/piano-lesson\n  - "hobbies/piano skipped: ill"\n  - Play music/piano\n');
  assert.equal(rewritePlanTargets('mon:\n  - music/piano/scales\n', 'music', 'hobbies/music'), 'mon:\n  - hobbies/music/piano/scales\n');
});

test('announcements: lines, round trip, expiry', () => {
  const a = parseAnnouncement('+Ella Take your music school pass! until 12-05 -- Sam, 12-04 07:40');
  assert.deepEqual(a, { text: 'Take your music school pass!', who: ['Ella'], until: '12-05', author: 'Sam', at: '12-04 07:40' });
  assert.equal(formatAnnouncement(a), '+Ella Take your music school pass! until 12-05 -- Sam, 12-04 07:40');
  assert.deepEqual(parseAnnouncement('Cutlets in the fridge'), { text: 'Cutlets in the fridge', who: [], until: null, author: null, at: null });
  assert.equal(parseAnnouncement('Wait until Friday -- Sam').text, 'Wait until Friday');
  const text = 'announcements:\n  - Cutlets in the fridge -- Sam, 12-04 18:05\n  - "+Max PE kit: in the hall -- Alex, 12-04 08:10"\n';
  const f = parseAnnouncements(text);
  assert.equal(f.announcements[1]!.text, 'PE kit: in the hall');
  assert.equal(serializeAnnouncements(f), text);
  assert.equal(expiresAt(f.announcements[0]!, '2026-12-04'), '2026-12-06 23:59'); // 3 days: to the end of the day after tomorrow
  assert.equal(expiresAt(a, '2026-12-04'), '2026-12-05 23:59');
  assert.equal(expiresAt(parseAnnouncement('x until 2027-01-02 10:00'), '2026-12-31'), '2027-01-02 10:00');
  assert.equal(fullStamp('01-02', '2026-12-31'), '2027-01-02');
  assert.equal(fullStamp('12-30', '2027-01-02'), '2026-12-30');
  assert.equal(serializeAnnouncements({ announcements: [], extra: {} }), '');
});

// ---------- plan changes on a Space ----------
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Space } from '../server/store.ts';
import * as engine from '../server/engine.ts';
import { applyPlanOps, announce, unannounce, currentAnnouncements } from '../server/plans.ts';
import { parseAnnouncement as ann } from '../shared/lines.ts';
import type { Actor } from '../server/types.ts';

const me = { email: 'o@x.y', name: 'O' } as Actor;
const NOW = '2026-12-01 18:40';

async function familySpace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-plan-'));
  const w = (rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
  w('space.yaml', 'name: Family\ntimezone: Europe/London\nplan: week\nslots:\n  after-school: 15:30-18:00\n  evening: 18:00-21:00\nmembers:\n  - email: a@x.y\n    name: Alex\n    role: owner\n  - email: k@x.y\n    name: Ella\n    role: editor\n');
  w('projects/music/project.yaml', 'title: Music\n');
  w('projects/music/piano-practice.yaml', 'title: Piano practice\nwho: Ella\naim: 5x/week\n');
  w('projects/money/project.yaml', 'title: Money\n');
  w('projects/money/council-tax.yaml', 'title: Pay council tax\nwho: Alex\ndeadline: 2026-12-15\n');
  w('plan/2026-W49.yaml', 'mon:\n  - music/piano-practice @evening\n  - money/council-tax +Alex\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: dir });
  return { dir, S: await new Space({ id: 'family', path: dir }).load() };
}
const planText = (dir: string, period = '2026-W49') => fs.readFileSync(path.join(dir, `plan/${period}.yaml`), 'utf8');

test('plan ops: done on a routine marks the line; on a one-off task completes the task', async () => {
  const { dir, S } = await familySpace();
  await S.change('done', me, (tx, d) => applyPlanOps(tx, d, '2026-W49', [
    { op: 'done', list: 'mon', what: 'music/piano-practice' },
    { op: 'done', list: 'mon', what: 'projects/money/council-tax' },
  ], NOW));
  assert.equal(planText(dir), 'mon:\n  - music/piano-practice @evening done 18:40\n  - money/council-tax +Alex\n');
  assert.ok(engine.taskAt(S.data, 'projects/money/council-tax')!.done);
  await S.change('undo', me, (tx, d) => applyPlanOps(tx, d, '2026-W49', [
    { op: 'undo', list: 'mon', index: 0 }, { op: 'undo', list: 'mon', what: 'money/council-tax' },
  ], NOW));
  assert.equal(planText(dir), 'mon:\n  - music/piano-practice @evening\n  - money/council-tax +Alex\n');
  assert.equal(engine.taskAt(S.data, 'projects/money/council-tax')!.done, null);
});

test('plan ops: add, move, skip, done without a line, set; bad lines are refused', async () => {
  const { dir, S } = await familySpace();
  await S.change('plan', me, (tx, d) => applyPlanOps(tx, d, '2026-W49', [
    { op: 'add', list: 'fri', line: 'Grandma arrives @18:00 ! -- train from York' },
    { op: 'move', list: 'mon', what: 'money/council-tax', to: 'tue' },
    { op: 'skip', list: 'wed', what: 'music/piano-practice', reason: 'concert' },
    { op: 'done', list: 'thu', what: 'Buy a cake +Ella', at: '9:05' },
    { op: 'set', note: 'Grandma stays Fri-Sun.' },
    { op: 'add', list: 'todo', line: 'Draft the board spec' },
    { op: 'done', list: 'todo', what: 'Draft the board spec' },
  ], NOW));
  assert.equal(planText(dir), `note: Grandma stays Fri-Sun.
mon:
  - music/piano-practice @evening
tue:
  - money/council-tax +Alex
wed:
  - music/piano-practice skipped concert
thu:
  - Buy a cake +Ella done 09:05
fri:
  - Grandma arrives @18:00 ! -- train from York
done:
  - Draft the board spec done 12-01
`);
  await assert.rejects(S.change('bad', me, (tx, d) => applyPlanOps(tx, d, '2026-W49', [{ op: 'add', list: 'mon', line: 'x @nowhere' }], NOW)), /operation 1 \(add\): line "x @nowhere": unknown slot/);
  await assert.rejects(S.change('bad', me, (tx, d) => applyPlanOps(tx, d, '2026-12', [{ op: 'add', list: 'mon', line: 'x' }], NOW)), /only in week files/);
  await assert.rejects(S.change('bad', me, (tx, d) => applyPlanOps(tx, d, '2026-W49', [{ op: 'remove', list: 'sat', what: 'nothing' }], NOW)), /no such line/);
  assert.match(planText(dir), /^note: Grandma/); // the failed changes left the file as it was
});

test('plan: renaming a task rewrites its plan lines', async () => {
  const { dir, S } = await familySpace();
  await S.change('rename', me, (tx, d) => engine.updateTask(tx, d, 'projects/music/piano-practice', { title: 'Piano' }));
  assert.equal(planText(dir), 'mon:\n  - music/piano @evening\n  - money/council-tax +Alex\n');
  assert.equal(S.data.plans.get('2026-W49')!.days.mon!.length, 2);
});

test('announcements: add, list current, remove; expired ones are dropped on the next write', async () => {
  const { dir, S } = await familySpace();
  await S.change('a', me, (tx, d) => announce(tx, d, ann('Old news -- Alex, 11-20 10:00'), '2026-11-20 10:00'));
  await S.change('b', me, (tx, d) => announce(tx, d, ann('+Ella Take your pass! until 12-02 -- Alex, 12-01 07:40'), NOW));
  assert.equal(fs.readFileSync(path.join(dir, 'announcements.yaml'), 'utf8'), 'announcements:\n  - +Ella Take your pass! until 12-02 -- Alex, 12-01 07:40\n');
  await S.change('c', me, (tx, d) => announce(tx, d, ann('Cutlets in the fridge -- Alex, 12-01 18:05'), NOW));
  assert.deepEqual(currentAnnouncements(S.data, NOW).map(x => x.a.text), ['Take your pass!', 'Cutlets in the fridge']);
  assert.deepEqual(currentAnnouncements(S.data, '2026-12-03 08:00').map(x => x.a.text), ['Cutlets in the fridge']); // 3 days by default
  assert.deepEqual(currentAnnouncements(S.data, '2026-12-04 00:00').map(x => x.a.text), []);
  await assert.rejects(S.change('d', me, (tx, d) => unannounce(tx, d, 0, 'Cutlets in the fridge', NOW)), /changed/);
  await S.change('d', me, (tx, d) => unannounce(tx, d, 0, 'Take your pass!', NOW));
  assert.deepEqual(S.data.announcements.announcements.map(a => a.text), ['Cutlets in the fridge']);
});
