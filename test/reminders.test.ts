// Reminders through Google Tasks: when a push comes, dodo repeats as Google recurrences, the task
// file fields, and the sync against a fake Google Tasks (server/reminders.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { remindMoment, googleRule, repeatPhrase } from '../shared/reminders.ts';
import { parseTask, serializeTask } from '../server/kinds/task.ts';
import { Reminders } from '../server/reminders.ts';
import { rpcAnswer, toolResult, gtaskOf } from '../server/tasksmcp.ts';
import { Space } from '../server/store.ts';
import * as engine from '../server/engine.ts';
import type { GList, GTask, GTaskInput, TasksApi } from '../server/tasksmcp.ts';

const slots = { slots: { morning: '07:00-09:00', evening: '18:00-22:00' }, slotsWeekend: { morning: '08:30-11:00' } };

test('reminders: when the push comes', () => {
  const f = (x: Partial<Parameters<typeof remindMoment>[0]>) => remindMoment({ due: null, deadline: null, remindAt: null, slot: null, ...x }, slots);
  assert.equal(f({ due: '2026-12-21', remindAt: '2026-12-20 18:00' }), '2026-12-20 18:00'); // remind_at with a date
  assert.equal(f({ due: '2026-12-21T14:30', remindAt: '09:00' }), '2026-12-21 14:30'); // due's time
  assert.equal(f({ due: '2026-12-21', remindAt: '07:15', slot: 'evening' }), '2026-12-21 07:15'); // remind_at's time on the due day
  assert.equal(f({ due: '2026-12-21', slot: 'evening' }), '2026-12-21 18:00'); // the slot's start
  assert.equal(f({ due: '2026-12-26', slot: 'morning' }), '2026-12-26 08:30'); // weekend slots at weekends
  assert.equal(f({ due: '2026-12-26', slot: 'evening' }), '2026-12-26 18:00'); // ... else the weekday one
  assert.equal(f({ due: '2026-12-21', slot: 'day' }), '2026-12-21 09:00'); // a slot without a time: the default
  assert.equal(f({ due: '2026-12-27' }), '2026-12-27 10:00'); // Sunday default
  assert.equal(f({ deadline: '2026-12-23' }), '2026-12-23 09:00'); // only a deadline: on its day
  assert.equal(f({ deadline: '2026-12-23', remindAt: '20:00' }), '2026-12-23 20:00');
  assert.equal(f({ remindAt: '20:00' }), null); // nothing to remind on
  assert.equal(remindMoment({ due: '2026-12-21', deadline: null, remindAt: null, slot: null }, slots, { weekday: '07:30', weekend: '11:00' }), '2026-12-21 07:30');
});

test('reminders: dodo repeats as Google recurrences, and back', () => {
  assert.deepEqual(googleRule('every day', '2026-12-21'), { interval: 1, dailySchedule: {} });
  assert.deepEqual(googleRule('every 3 days', '2026-12-21', '2027-03-31'), { interval: 3, dailySchedule: {}, endDate: '2027-03-31' });
  assert.deepEqual(googleRule('every week', '2026-12-23'), { interval: 1, weeklySchedule: { daysOfWeek: ['WEDNESDAY'] } });
  assert.deepEqual(googleRule('every sun,mon,wed', '2026-12-21'), { interval: 1, weeklySchedule: { daysOfWeek: ['MONDAY', 'WEDNESDAY', 'SUNDAY'] } });
  assert.deepEqual(googleRule('every weekday', '2026-12-21'), { interval: 1, weeklySchedule: { daysOfWeek: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'] } });
  assert.deepEqual(googleRule('every 25th', '2026-12-25'), { interval: 1, monthlySchedule: { dayOfMonth: 25 } });
  assert.deepEqual(googleRule('every last day', '2026-12-31'), { interval: 1, monthlySchedule: { dayOfMonth: -1 } });
  assert.deepEqual(googleRule('every 3 months', '2026-12-19'), { interval: 3, monthlySchedule: { dayOfMonth: 19 } });
  assert.deepEqual(googleRule('every year', '2026-03-05'), { interval: 1, yearlySchedule: {} });
  assert.equal(googleRule('every! 3 days', '2026-12-21'), null); // from completion: one occurrence at a time
  assert.equal(googleRule('sometimes', '2026-12-21'), null);
  assert.equal(googleRule('every day', null), null);
  for (const [phrase, due] of [['every day', '2026-12-21'], ['every 3 days', '2026-12-21'], ['every mon,wed', '2026-12-21'], ['every weekday', '2026-12-21'], ['every 25th', '2026-12-25'], ['every last day', '2026-12-31'], ['every year', '2026-03-05']] as const) {
    assert.deepEqual(googleRule(repeatPhrase(googleRule(phrase, due)!), due), googleRule(phrase, due), phrase);
  }
  assert.equal(repeatPhrase({ monthlySchedule: { monthlyDayOfWeek: { weekNumber: 3, dayOfWeek: 'TUESDAY' } } }), null);
});

test('reminders: the task file keeps remind, remind_at and the Google ids', () => {
  const text = 'title: Pay rent\ndue: 2026-12-25\nremind: [Alex, Sam]\nremind_at: "9:30"\ngoogle:\n  Alex: abc-123\n  Sam: def\n';
  const t = parseTask(text, 'inbox/pay-rent');
  assert.deepEqual(t.remind, ['Alex', 'Sam']);
  assert.equal(t.remindAt, '09:30');
  assert.deepEqual(t.google, { Alex: 'abc-123', Sam: 'def' });
  const again = parseTask(serializeTask(t), 'inbox/pay-rent');
  assert.deepEqual([again.remind, again.remindAt, again.google], [t.remind, t.remindAt, t.google]);
  assert.equal(parseTask('title: x\nremind: All\n', 'inbox/x').remind.length, 0); // never everyone
  assert.throws(() => parseTask('title: x\nremind_at: soon\n', 'inbox/x'), /remind_at/);
});

test('reminders: Tasks MCP answers, as JSON or an event stream', () => {
  const answer = { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"tasks":[{"id":"x","title":"T","scheduledDate":"2026-12-21","scheduledTime":"09:00:00","recurrenceRule":{"dailySchedule":{}}}]}' }] } };
  const sse = `event: message\ndata: ${JSON.stringify(answer)}\n\n`;
  for (const a of [rpcAnswer(JSON.stringify(answer), 'application/json'), rpcAnswer(sse, 'text/event-stream')]) {
    const r = toolResult(a) as { tasks: unknown[] };
    const t = gtaskOf(r.tasks[0])!;
    assert.deepEqual([t.id, t.title, t.scheduledTime, t.completed, !!t.recurrenceRule], ['x', 'T', '09:00:00', false, true]);
  }
  assert.throws(() => toolResult({ result: { isError: true, content: [{ type: 'text', text: 'Permanently deleting resources is not allowed' }] } }), /not allowed/);
});

// ---------- the sync, against a fake Google Tasks ----------
class FakeTasks implements TasksApi {
  tasks = new Map<string, GTask>();
  listsOf: GList[] = [{ id: '~default', title: 'My Tasks' }];
  calls: string[] = [];
  private n = 0;
  private prefix: string;
  constructor(prefix: string) { this.prefix = prefix; }
  private stamp(): string { return new Date(Date.now() + 60000).toISOString(); }
  async lists() { return this.listsOf.map(l => ({ ...l })); }
  async createList(title: string) { const l = { id: `${this.prefix}L${++this.n}`, title }; this.listsOf.push(l); this.calls.push(`list ${title}`); return l; }
  async all() { return [...this.tasks.values()].map(t => structuredClone(t)); }
  async create(i: GTaskInput) {
    const t: GTask = {
      id: `${this.prefix}${++this.n}`, title: i.title ?? '', description: i.description ?? '', completed: false, deleted: false, taskListId: i.taskListId ?? '~default',
      scheduledDate: i.scheduledDate ?? null, scheduledTime: i.scheduledTime ?? null, deadlineDate: i.deadlineDate ?? null, recurrenceRule: i.recurrenceRule ?? null, lastModified: this.stamp(),
    };
    this.tasks.set(t.id, t);
    this.calls.push(`create ${t.title}`);
    return structuredClone(t);
  }
  async update(id: string, i: GTaskInput, series = false) {
    const t = this.tasks.get(id)!;
    for (const [k, v] of Object.entries(i)) if (k !== 'timeZone' && v !== undefined) (t as unknown as Record<string, unknown>)[k] = v === '' ? null : v;
    t.lastModified = this.stamp();
    this.calls.push(`update ${Object.keys(i).filter(k => k !== 'timeZone').sort().join(',')}${series ? ' series' : ''}`);
    return structuredClone(t);
  }
  async complete(id: string) {
    const t = this.tasks.get(id)!;
    t.completed = true;
    this.calls.push(`complete ${t.title}`);
    if (t.recurrenceRule) { // Google makes the next occurrence, a task of its own
      const next = { ...structuredClone(t), id: `${this.prefix}${++this.n}`, completed: false, scheduledDate: '2027-01-04' };
      this.tasks.set(next.id, next);
    }
  }
  async uncomplete(id: string) { this.tasks.get(id)!.completed = false; this.calls.push('uncomplete'); }
  async remove(id: string, series = false) { this.tasks.get(id)!.deleted = true; this.calls.push(`remove${series ? ' series' : ''}`); }
  /** what a person does in Google */
  edit(id: string, f: Partial<GTask>) { Object.assign(this.tasks.get(id)!, f, { lastModified: this.stamp() }); }
  open() { return [...this.tasks.values()].filter(t => !t.completed && !t.deleted); }
}

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-rem-'));
  fs.writeFileSync(path.join(dir, 'space.yaml'), 'name: Family\ntimezone: Europe/London\nmembers:\n  - email: a@x.y\n    name: Alex\n    role: owner\n  - email: s@x.y\n    name: Sam\n    role: editor\n  - email: k@x.y\n    name: Kit\n    role: editor\n');
  fs.mkdirSync(path.join(dir, 'inbox'));
  fs.writeFileSync(path.join(dir, 'inbox/project.yaml'), 'title: Inbox\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: dir });
  const s = await new Space({ id: 'family', path: dir }, { gitAuthor: { name: 't', email: 't@t' } }).load();
  const google = { 'a@x.y': new FakeTasks('a'), 's@x.y': new FakeTasks('s') };
  const r = new Reminders({
    spaces: [s], stateFile: path.join(dir, '..', path.basename(dir) + '-reminders.json'), baseUrl: 'https://dodo.test',
    connected: async () => Object.keys(google), tasksOf: async e => google[e as keyof typeof google] ?? null,
  });
  const write = (rel: string, text: string) => s.change(`write ${rel}`, null, tx => tx.write(rel, text));
  const task = (p: string) => engine.findTask(s.data, p);
  const log = () => execFileSync('git', ['log', '--format=%s'], { cwd: dir, encoding: 'utf8' }).trim().split('\n');
  return { s, r, A: google['a@x.y'], Sm: google['s@x.y'], write, task, log };
}

test('reminders sync: mirror, renames both ways, snooze, done for all, removal', async () => {
  const { s, r, A, Sm, write, task, log } = await setup();
  await write('inbox/pay-rent.yaml', 'title: Pay rent\ndue: 2026-12-28\nremind: [Alex, Sam]\nnotes: |\n  Account 12\n  Ref: flat\n');
  await r.pass();
  const [ga] = A.open(), [gs] = Sm.open();
  assert.deepEqual([ga!.title, ga!.scheduledDate, ga!.scheduledTime], ['Pay rent', '2026-12-28', '09:00:00']);
  assert.equal(ga!.description, 'Account 12\nRef: flat\n\nhttps://dodo.test/#/task/family/inbox/pay-rent');
  assert.ok(A.listsOf.some(l => l.title === 'dodo · Family' && l.id === ga!.taskListId));
  assert.deepEqual(task('inbox/pay-rent').google, { Alex: ga!.id, Sam: gs!.id });
  A.calls.length = 0;
  await r.pass();
  assert.deepEqual(A.calls, []); // nothing changed: nothing sent

  // renamed in dodo: the file moves, the link stays, Google gets the title and the new link
  await s.change('rename', null, (tx, data) => engine.updateTask(tx, data, 'inbox/pay-rent', { title: 'Rent' }));
  await r.pass();
  assert.equal(A.tasks.get(ga!.id)!.title, 'Rent');
  assert.match(A.tasks.get(ga!.id)!.description, /#\/task\/family\/inbox\/rent$/);
  assert.equal(task('inbox/rent').google.Alex, ga!.id);

  // renamed in Google: dodo renames the task
  A.edit(ga!.id, { title: 'Rent December' });
  await r.pass();
  assert.equal(task('inbox/rent-december').title, 'Rent December');
  assert.equal(log()[0]!.startsWith('Rename via Google Tasks (Alex)'), true);
  assert.equal(Sm.tasks.get(gs!.id)!.title, 'Rent December'); // and Sam's mirror follows

  // a snooze in Google stays there; a new plan in dodo is sent
  A.edit(ga!.id, { scheduledDate: '2026-12-29', scheduledTime: '18:00:00' });
  await r.pass();
  assert.equal(task('inbox/rent-december').due, '2026-12-28');
  assert.equal(A.tasks.get(ga!.id)!.scheduledTime, '18:00:00');
  await s.change('plan', null, (tx, data) => engine.updateTask(tx, data, 'inbox/rent-december', { due: '2026-12-30', remindAt: '07:45' }));
  await r.pass();
  assert.deepEqual([A.tasks.get(ga!.id)!.scheduledDate, A.tasks.get(ga!.id)!.scheduledTime], ['2026-12-30', '07:45:00']);

  // deleted by Sam in Google: Sam's reminder is removed, the task stays
  Sm.edit(gs!.id, { deleted: true });
  await r.pass();
  assert.deepEqual(task('inbox/rent-december').remind, ['Alex']);
  assert.deepEqual(task('inbox/rent-december').google, { Alex: ga!.id });

  // done in Google: done in dodo
  A.edit(ga!.id, { completed: true });
  await r.pass();
  assert.ok(task('inbox/rent-december').done);
  assert.ok(log().includes('Done via Google Tasks (Alex): Rent December'));
  // reopened in dodo: reopened in Google
  await s.change('reopen', null, (tx, data) => engine.reopenTask(tx, data, 'inbox/rent-december'));
  await r.pass();
  assert.equal(A.tasks.get(ga!.id)!.completed, false);

  // the bell taken off in dodo: the mirror goes
  await s.change('bell off', null, (tx, data) => engine.updateTask(tx, data, 'inbox/rent-december', { remind: [] }));
  await r.pass();
  assert.equal(A.tasks.get(ga!.id)!.deleted, true);
  assert.deepEqual(task('inbox/rent-december').google, {});
});

test('reminders sync: done in dodo for all, a copy, a deleted task, no date', async () => {
  const { s, r, A, Sm, write, task } = await setup();
  await write('inbox/tax.yaml', 'title: Council tax\ndeadline: 2026-12-31\nremind: [Alex, Sam]\n');
  await r.pass();
  const [ga] = A.open(), [gs] = Sm.open();
  assert.deepEqual([ga!.scheduledDate, ga!.scheduledTime, ga!.deadlineDate], ['2026-12-31', '09:00:00', '2026-12-31']);
  // the deadline moved in Google is taken
  A.edit(ga!.id, { deadlineDate: '2027-01-15' });
  await r.pass();
  assert.equal(task('inbox/tax').deadline, '2027-01-15');
  // done in dodo: both mirrors are completed
  await s.change('done', null, (tx, data) => engine.completeTask(tx, data, 'inbox/tax'));
  await r.pass();
  assert.equal(A.tasks.get(ga!.id)!.completed, true);
  assert.equal(Sm.tasks.get(gs!.id)!.completed, true);

  // a copy with the same ids loses them, and gets mirrors of its own
  await write('inbox/gym.yaml', 'title: Gym\ndue: 2026-12-22 18:30\nremind: Alex\n');
  await r.pass();
  const gym = task('inbox/gym').google.Alex!;
  fs.copyFileSync(path.join(s.dir, 'inbox/gym.yaml'), path.join(s.dir, 'inbox/gym-2.yaml'));
  await s.change('copy', null, tx => tx.write('inbox/gym-2.yaml', fs.readFileSync(path.join(s.dir, 'inbox/gym.yaml'), 'utf8')));
  await r.pass();
  assert.equal(task('inbox/gym').google.Alex, gym);
  assert.ok(task('inbox/gym-2').google.Alex && task('inbox/gym-2').google.Alex !== gym);
  assert.equal(A.open().filter(t => t.title === 'Gym').length, 2);

  // the task deleted in dodo: its mirror is removed
  await s.change('delete', null, (tx, data) => engine.deleteTask(tx, data, 'inbox/gym-2'));
  await r.pass();
  assert.equal(A.open().filter(t => t.title === 'Gym').length, 1);

  // no date: no mirror (and one that had a date loses it)
  await s.change('undate', null, (tx, data) => engine.updateTask(tx, data, 'inbox/gym', { due: null }));
  await r.pass();
  assert.equal(A.tasks.get(gym)!.deleted, true);
  assert.deepEqual(task('inbox/gym').google, {});
  assert.deepEqual(task('inbox/gym').remind, ['Alex']); // the bell stays for when it has a date
});

test('reminders sync: a repeating task is a Google series; occurrences follow', async () => {
  const { s, r, A, write, task } = await setup();
  await write('inbox/bins.yaml', 'title: Bins\ndue: 2026-12-28\nrepeat: every mon\nslot: evening\nremind: Alex\n');
  await r.pass();
  const [g1] = A.open();
  assert.deepEqual(g1!.recurrenceRule, { interval: 1, weeklySchedule: { daysOfWeek: ['MONDAY'] } });
  assert.equal(g1!.scheduledTime, '09:00:00'); // the Space has no slot times: the default
  // done in dodo: the occurrence is completed in Google, the next one is followed
  await s.change('done', null, (tx, data) => engine.completeTask(tx, data, 'inbox/bins'));
  await r.pass();
  assert.equal(A.tasks.get(g1!.id)!.completed, true);
  await r.pass();
  const g2 = task('inbox/bins').google.Alex!;
  assert.notEqual(g2, g1!.id);
  assert.equal(A.tasks.get(g2)!.completed, false);
  // ticked in Google: dodo moves on once
  const due = task('inbox/bins').due;
  A.edit(g2, { completed: true });
  await A.complete(g2); // Google makes the next occurrence
  await r.pass();
  assert.ok(task('inbox/bins').due! > due!);
  assert.deepEqual(task('inbox/bins').ticks.map(x => x.due), ['2026-12-28', due]); // a tick each, from dodo and from Google
  await r.pass();
  const g3 = task('inbox/bins').google.Alex!;
  assert.ok(g3 !== g2 && !A.tasks.get(g3)!.completed);
});

test('reminders sync: the last occurrence, ticked and taken back in Google', async () => {
  const { r, A, write, task } = await setup();
  await write('inbox/form.yaml', 'title: Form\ndue: 2026-12-28\nrepeat: every! 10 days\nuntil: 2026-12-29\nremind: Alex\n');
  await r.pass();
  const [g] = A.open();
  A.edit(g!.id, { completed: true });
  await r.pass();
  assert.deepEqual([!!task('inbox/form').done, task('inbox/form').ticks.map(x => x.due)], [true, ['2026-12-28']]);
  A.edit(g!.id, { completed: false });
  await r.pass();
  assert.deepEqual([task('inbox/form').done, task('inbox/form').ticks], [null, []]);
});

test('reminders: adopting a Google task dodo did not make', async () => {
  const { s, r, A, task } = await setup();
  const g = await A.create({ title: 'Call plumber', description: 'Number in email', scheduledDate: '2026-12-23', scheduledTime: '11:00:00' });
  await A.create({ title: 'Undated' });
  const unlinked = await r.unlinked('a@x.y');
  assert.deepEqual(unlinked.map(x => x.title).sort(), ['Call plumber', 'Undated']);
  const actor = { email: 'a@x.y', name: 'Alex', client: null, request: null };
  await assert.rejects(r.adopt('a@x.y', unlinked.find(x => x.title === 'Undated')!.id, s, actor, null, null), /no date/);
  const p = await r.adopt('a@x.y', g.id, s, actor, null, null);
  const t = task(p);
  assert.deepEqual([t.title, t.due, t.remindAt, t.remind, t.google], ['Call plumber', '2026-12-23', '11:00', ['Alex'], { Alex: g.id }]);
  assert.deepEqual((await r.unlinked('a@x.y')).map(x => x.title), ['Undated']);
  await r.pass(); // the Google task becomes the mirror: it gets the dodo link, nothing is duplicated
  assert.match(A.tasks.get(g.id)!.description, /^Number in email\n\nhttps:\/\/dodo\.test\/#\/task\/family\/inbox\/call-plumber$/);
  assert.equal(A.open().filter(x => x.title === 'Call plumber').length, 1);
  assert.equal(A.tasks.get(g.id)!.scheduledTime, '11:00:00');
});
