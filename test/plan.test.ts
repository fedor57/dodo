// Plan lines, plan files and messages (docs/storage-format.md, Plan files and Messages).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePlanLine, formatPlanLine, isBad, linkTarget, linkName, type PlanLine } from '../shared/lines.ts';
import { parsePlan, serializePlan } from '../server/kinds/plan.ts';
import { parseMessage, serializeMessage } from '../server/kinds/message.ts';
import { parseShow, currentMessages, isExpired, parseAlert, alerting, type Showing } from '../shared/messages.ts';
import type { BoardMessage, Plan } from '../shared/types.ts';
import { rewritePlanTargets } from '../server/store.ts';
import { newWeekId, planMigration, applyMigration } from '../scripts/migrate-week-ids.ts';
import { validateSpace } from '../scripts/validate.ts';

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
planned: 2026-11-29
goals: [piano, tidy-flat]
`;

test('plan file: round trip; unreadable lines move to comments when dodo writes it', () => {
  const p = parsePlan(WEEK, '2026-12-W1', ctx);
  assert.equal(p.status, 'planned');
  assert.equal(p.days.mon!.length, 3);
  assert.ok(isBad(p.days.mon![2]!));
  assert.deepEqual([p.planned, p.goals], ['2026-11-29', ['piano', 'tidy-flat']]);
  assert.equal(serializePlan(p, '2026-12-04 10:00'), `status: planned
note: Grandma stays Fri-Sun.
planned: 2026-11-29
goals: [piano, tidy-flat]
mon:
  - music/piano-practice @evening 40m done 18:40
  - home/groceries +Alex skipped Ocado delivery tomorrow
fri:
  - Grandma arrives @18:00 ! -- train from York
comments:
  - dodo, 2026-12-04 10:00: "could not read a line in mon (unknown slot @evning (slots: morning, after-school, evening)): music/piano @evning"
`);
  const again = parsePlan(serializePlan(p, '2026-12-04 10:00'), '2026-12-W1', ctx);
  assert.equal(again.comments.length, 1);
  assert.match(again.comments[0]!.text, /music\/piano @evning$/);
  assert.throws(() => parsePlan('', 'week-49'), /not a plan period/);
});

test('plan file: moving an item rewrites its lines', () => {
  const text = 'mon:\n  - music/piano @evening\n  - music/piano-lesson\n  - "music/piano skipped: ill"\n  - Play music/piano\n';
  assert.equal(rewritePlanTargets(text, 'music/piano', 'hobbies/piano'),
    'mon:\n  - hobbies/piano @evening\n  - music/piano-lesson\n  - "hobbies/piano skipped: ill"\n  - Play music/piano\n');
  assert.equal(rewritePlanTargets('mon:\n  - music/piano/scales\n', 'music', 'hobbies/music'), 'mon:\n  - hobbies/music/piano/scales\n');
  assert.equal(rewritePlanTargets('goals:\n  - music\nmon:\n  - music practice\n', 'music', 'hobbies'), 'goals:\n  - music\nmon:\n  - music practice\n'); // a project's bare name is no link
});

test('messages: file round trip, `at` with a window', () => {
  const text = 'title: Ella, your pass\nwho: Ella\nat: every sat 07:00-10:00\nuntil: 2027-07-15\nalert: 07:45 30m\nby: Sam\nnotes: Music school Saturdays, see context/music-school.md\n';
  const f = parseMessage(text, 'messages/ella-pass');
  assert.deepEqual({ ...f, extra: undefined }, { path: 'messages/ella-pass', title: 'Ella, your pass', who: ['Ella'], at: 'every sat 07:00-10:00', until: '2027-07-15', alert: '07:45 30m', by: 'Sam', notes: 'Music school Saturdays, see context/music-school.md', extra: undefined });
  assert.equal(serializeMessage(f), text);
  assert.deepEqual(parseShow('every sat 7:00-10:00'), { at: { rule: { unit: 'weekdays', days: [6], n: 1, fromCompletion: false }, time: '07:00' }, from: '07:00', to: '10:00' });
  assert.deepEqual(parseShow('2026-12-04 18:05'), { at: { once: '2026-12-04', time: '18:05' }, from: '18:05', to: null });
  assert.equal(parseShow('2026-12-04')!.to, null); // a date's dashes are not a window
  assert.equal(parseShow('whenever'), null);
});

const msg = (fields: Partial<BoardMessage>): BoardMessage => ({ space: 'family', id: 'messages/x', title: 'x', who: null, at: null, until: null, alert: null, by: null, notes: null, repeating: false, ...fields });
const week = (days: Plan['days']): Plan => ({ space: 'family', period: '2026-12-W1', kind: 'week', exists: true, status: null, note: null, days, planned: null, goals: [], review: null, comments: [] });
const ids = (list: Showing[]) => list.map(x => x.message.id);

test('messages: an alert from its time, for its minutes, while the message shows', () => {
  assert.deepEqual(parseAlert('7:45 1h'), { time: '07:45', minutes: 60 });
  assert.deepEqual(parseAlert('07:45'), { time: '07:45', minutes: 30 });
  assert.equal(parseAlert('soon'), null);
  const m = msg({ at: 'every sat 07:00-10:00', alert: '07:45 30m' });
  const at = (now: string) => alerting(currentMessages([m], [], now), now).length;
  assert.equal(at('2026-12-05 07:44'), 0);
  assert.equal(at('2026-12-05 07:45'), 1);
  assert.equal(at('2026-12-05 08:14'), 1);
  assert.equal(at('2026-12-05 08:15'), 0);
  assert.equal(at('2026-12-06 07:50'), 0); // not a Saturday: not shown, so no alert
  const done = week({ sat: [line('messages/x done 07:50')] });
  assert.equal(alerting(currentMessages([m], [done], '2026-12-05 07:55'), '2026-12-05 07:55').length, 0); // done today
});

test('messages: what shows when', () => {
  const posted = msg({ id: 'messages/cutlets', at: '2026-12-01 18:05', until: '2026-12-03' });
  const later = msg({ id: 'messages/later', at: '2026-12-04 07:00-09:00' });
  const forever = msg({ id: 'messages/forever' });
  const pass = msg({ id: 'messages/pass', at: 'every sat 07:00-10:00', repeating: true, until: '2026-12-31' });
  const all = [posted, later, forever, pass];
  assert.deepEqual(ids(currentMessages(all, [], '2026-12-01 18:00')), ['messages/forever']); // not yet
  assert.deepEqual(ids(currentMessages(all, [], '2026-12-03 23:59')), ['messages/cutlets', 'messages/forever']);
  assert.ok(isExpired(posted, '2026-12-04 00:00') && !isExpired(forever, '2030-01-01 00:00') && !isExpired(pass, '2030-01-01 00:00'));
  assert.deepEqual(ids(currentMessages(all, [], '2026-12-04 08:00')), ['messages/later', 'messages/forever']);
  assert.deepEqual(ids(currentMessages(all, [], '2026-12-04 09:01')), ['messages/forever']);
  // Saturday 5 Dec: the rule's window
  assert.deepEqual(ids(currentMessages([pass], [], '2026-12-05 06:59')), []);
  assert.deepEqual(currentMessages([pass], [], '2026-12-05 07:00').map(x => [x.date, x.from, x.to]), [['2026-12-05', '2026-12-05 07:00', '2026-12-05 10:00']]);
  assert.deepEqual(ids(currentMessages([pass], [], '2026-12-05 10:01')), []);
  // plan lines: done = dismissed that day; skipped = cancelled; a line on another day adds it, @time moves the start
  const line = (t: string) => parsePlanLine(t, ctx) as PlanLine;
  assert.deepEqual(ids(currentMessages([pass], [week({ sat: [line('messages/pass done 07:42')] })], '2026-12-05 08:00')), []);
  assert.deepEqual(ids(currentMessages([pass], [week({ sat: [line('messages/pass skipped: half term')] })], '2026-12-05 08:00')), []);
  assert.deepEqual(currentMessages([pass], [week({ fri: [line('messages/pass @18:00')] })], '2026-12-04 19:00').map(x => x.from), ['2026-12-04 18:00']);
  assert.deepEqual(ids(currentMessages([{ ...pass, space: 'other' }], [week({ sat: [line('messages/pass done 07:42')] })], '2026-12-05 08:00')), ['messages/pass']); // another Space's plan
  assert.deepEqual(ids(currentMessages([pass], [], '2027-01-02 08:00')), []); // the rule ended
});

// ---------- plan changes on a Space ----------
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Space } from '../server/store.ts';
import * as engine from '../server/engine.ts';
import { applyPlanOps, nowStamp } from '../server/plans.ts';
import { createMessage, updateMessage, dismissMessage, deleteMessage } from '../server/messages.ts';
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
  w('plan/2026-12-W1.yaml', 'mon:\n  - music/piano-practice @evening\n  - money/council-tax +Alex\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: dir });
  return { dir, S: await new Space({ id: 'family', path: dir }).load() };
}
const planText = (dir: string, period = '2026-12-W1') => fs.readFileSync(path.join(dir, `plan/${period}.yaml`), 'utf8');

test('plan ops: done on a routine marks the line; on a one-off task completes the task', async () => {
  const { dir, S } = await familySpace();
  await S.change('done', me, (tx, d) => applyPlanOps(tx, d, '2026-12-W1', [
    { op: 'done', list: 'mon', what: 'music/piano-practice' },
    { op: 'done', list: 'mon', what: 'projects/money/council-tax' },
  ], NOW));
  assert.equal(planText(dir), 'mon:\n  - music/piano-practice @evening done 18:40\n  - money/council-tax +Alex\n');
  assert.ok(engine.taskAt(S.data, 'projects/money/council-tax')!.done);
  await S.change('undo', me, (tx, d) => applyPlanOps(tx, d, '2026-12-W1', [
    { op: 'undo', list: 'mon', index: 0 }, { op: 'undo', list: 'mon', what: 'money/council-tax' },
  ], NOW));
  assert.equal(planText(dir), 'mon:\n  - music/piano-practice @evening\n  - money/council-tax +Alex\n');
  assert.equal(engine.taskAt(S.data, 'projects/money/council-tax')!.done, null);
});

test('plan ops: add, move, skip, done without a line, set; bad lines are refused', async () => {
  const { dir, S } = await familySpace();
  await S.change('plan', me, (tx, d) => applyPlanOps(tx, d, '2026-12-W1', [
    { op: 'add', list: 'fri', line: 'Grandma arrives @18:00 ! -- train from York' },
    { op: 'move', list: 'mon', what: 'money/council-tax', to: 'tue' },
    { op: 'skip', list: 'wed', what: 'music/piano-practice', reason: 'concert' },
    { op: 'done', list: 'thu', what: 'Buy a cake +Ella', at: '9:05' },
    { op: 'set', note: 'Grandma stays Fri-Sun.' },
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
`);
  await assert.rejects(S.change('bad', me, (tx, d) => applyPlanOps(tx, d, '2026-12-W1', [{ op: 'add', list: 'mon', line: 'x @nowhere' }], NOW)), /operation 1 \(add\): line "x @nowhere": unknown slot/);
  await assert.rejects(S.change('bad', me, (tx, d) => applyPlanOps(tx, d, '2026-12', [{ op: 'add', list: 'mon', line: 'x' }], NOW)), /only in week files/);
  await assert.rejects(S.change('bad', me, (tx, d) => applyPlanOps(tx, d, '2026-12-W1', [{ op: 'remove', list: 'sat', what: 'nothing' }], NOW)), /no such line/);
  assert.match(planText(dir), /^note: Grandma/); // the failed changes left the file as it was
});

test('plan: renaming a task rewrites its plan lines', async () => {
  const { dir, S } = await familySpace();
  await S.change('rename', me, (tx, d) => engine.updateTask(tx, d, 'projects/music/piano-practice', { title: 'Piano' }));
  assert.equal(planText(dir), 'mon:\n  - music/piano @evening\n  - money/council-tax +Alex\n');
  assert.equal(S.data.plans.get('2026-12-W1')!.days.mon!.length, 2);
});

test('messages: post, rename, dismiss (one-off: removed; repeating: a done line), expired ones go at the next change', async () => {
  const { dir, S } = await familySpace();
  const read = (rel: string) => fs.readFileSync(path.join(dir, rel), 'utf8');
  await S.change('a', me, async (tx, d) => { await createMessage(tx, d, { title: 'Old news', at: '2026-11-20 10:00', until: '2026-11-22' }, '2026-11-20 10:00'); });
  let pass = '';
  await S.change('b', me, async (tx, d) => { pass = await createMessage(tx, d, { title: 'Take your pass!', who: ['Ella'], at: 'every sat 07:00-10:00', by: 'Alex' }, NOW); });
  assert.equal(pass, 'messages/take-your-pass');
  assert.ok(!fs.existsSync(path.join(dir, 'messages/old-news.yaml'))); // expired: removed with the next change
  assert.equal(read('messages/take-your-pass.yaml'), 'title: Take your pass!\nwho: Ella\nat: every sat 07:00-10:00\nby: Alex\n');
  await assert.rejects(S.change('bad', me, (tx, d) => createMessage(tx, d, { title: 'x', at: 'sometime' }, NOW)), /at: "sometime"/);
  // a done line on Saturday, then a rename keeps it pointing at the message
  await S.change('c', me, (tx, d) => dismissMessage(tx, d, pass, '2026-12-05', '2026-12-05 07:42'));
  assert.match(planText(dir), /sat:\n {2}- messages\/take-your-pass done 07:42\n/);
  await S.change('d', me, async (tx, d) => { pass = await updateMessage(tx, d, pass, { title: 'Ella, your pass' }, NOW); });
  assert.equal(pass, 'messages/ella-your-pass');
  assert.match(planText(dir), /- messages\/ella-your-pass done 07:42/);
  assert.equal(nowStamp(S.data).length, 16);
  // a one-off is removed when dismissed
  await S.change('e', me, async (tx, d) => { await createMessage(tx, d, { title: 'Cutlets in the fridge', at: NOW, until: '2026-12-03' }, NOW); });
  await S.change('f', me, (tx, d) => dismissMessage(tx, d, 'messages/cutlets-in-the-fridge', '2026-12-01', NOW));
  assert.deepEqual([...S.data.messages.keys()], ['messages/ella-your-pass']);
  await S.change('g', me, (tx, d) => deleteMessage(tx, d, pass));
  assert.equal(S.data.messages.size, 0);
});

test('migration: ISO week files are renamed by their Sunday, content and links kept', async () => {
  assert.deepEqual(['2026-W49', '2026-W52', '2026-W53', '2027-W01', '2027-W05', '2024-W01', '2027-W53', '2026-12'].map(newWeekId),
    ['2026-12-W1', '2026-12-W4', '2027-01-W1', '2027-01-W2', '2027-02-W1', '2024-01-W1', null, null]);
  const { dir, S } = await familySpace();
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' });
  const text = 'mon:\n  - music/piano-practice done 07:50 25m\n  - messages/pass skipped: half term\n'; // as a person wrote it: kept to the letter
  git('mv', 'plan/2026-12-W1.yaml', 'plan/2026-W49.yaml');
  fs.writeFileSync(path.join(dir, 'plan/2026-W53.yaml'), text);
  fs.writeFileSync(path.join(dir, 'projects/music/piano-practice.yaml'), 'title: Piano practice\nnotes: See [[plan/2026-W53]]\n');
  assert.throws(() => planMigration(dir), /uncommitted/);
  git('add', '-A'); git('commit', '-qm', 'old names');
  assert.ok(validateSpace(dir).some(e => !e.warning && /not a period/.test(e.text)));
  const m = planMigration(dir);
  assert.deepEqual(m, { renames: [{ from: 'plan/2026-W49', to: 'plan/2026-12-W1' }, { from: 'plan/2026-W53', to: 'plan/2027-01-W1' }], links: ['projects/music/piano-practice.yaml'], other: [] });
  applyMigration(dir, m);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(planText(dir, '2027-01-W1'), text);
  assert.match(fs.readFileSync(path.join(dir, 'projects/music/piano-practice.yaml'), 'utf8'), /\[\[plan\/2027-01-W1\]\]/);
  await S.load();
  assert.deepEqual([...S.data.plans.keys()].sort(), ['2026-12-W1', '2027-01-W1']);
  assert.deepEqual(planMigration(dir).renames, []); // a second run finds nothing
  assert.deepEqual(validateSpace(dir).filter(e => !e.warning), []);
});
