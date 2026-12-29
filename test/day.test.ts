// Assembling a day (shared/day.ts) on a fixture family Space: one week (2026-12-W1,
// Mon 30 Nov - Sun 6 Dec) with every kind of entry. "Today" is Friday 4 December.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assembleDay, concernsMember, forAll, detailOf, type DaySpace, type DayEntry } from '../shared/day.ts';
import { parsePlanLine, type PlanLine } from '../shared/lines.ts';
import { WEEKDAYS } from '../shared/rhythm.ts';
import type { Plan, Task } from '../shared/types.ts';

const FRI = '2026-12-04';
const email = (n: string) => `${n.toLowerCase()}@x.y`;
const members = ['Alex', 'Sam', 'Ella', 'Max'].map(name => ({ name, email: email(name), role: 'editor' as const }));

function task(id: string, f: Partial<Task> & { who?: Task['who'] } = {}): Task {
  return {
    space: 'family', id: `projects/${id}`, title: id.split('/').pop()!.replace(/-/g, ' '), name: null, description: '', projectId: `projects/${id.split('/')[0]}`,
    sectionId: null, parentId: null, priority: 4, size: null, due: null, deadline: null, who: null, source: null, comments: [], done: null, created: null, updated: null,
    at: null, cadence: null, aim: null, days: [], slot: null, effort: null, rotate: null, until: null, remind: [], remindAt: null, ...f,
  };
}
const due = (date: string) => ({ date, string: '', recurring: false });
const lines = (...l: string[]): PlanLine[] => l.map(x => parsePlanLine(x) as PlanLine);
function week(period: string, days: Partial<Record<typeof WEEKDAYS[number], PlanLine[]>>): Plan {
  return { space: 'family', period, kind: 'week', exists: true, status: null, note: null, days, todo: [], doing: [], done: [], review: null, comments: [] };
}

const tasks: Task[] = [
  task('music/piano-practice', { title: 'Piano practice', who: [email('Ella')], aim: '5x/week', effort: '30m', slot: 'evening' }),
  task('music/piano-lesson', { title: 'Piano lesson', who: [email('Ella')], at: 'every tue 17:00' }),
  task('clubs/sparks', { title: 'Sparks', who: [email('Max')], at: 'every fri 18:00' }),
  task('home/vacuum', { title: 'Vacuum the flat', name: 'Vacuum', who: [email('Max'), email('Ella')], rotate: 'weekly', cadence: 'weekly' }),
  task('money/council-tax', { title: 'Pay council tax', who: [email('Alex')], deadline: '2026-12-15' }),
  task('health/dentist', { title: 'Dentist', who: [email('Alex')], at: '2026-12-04 10:00' }),
  task('home/bin-day', { title: 'Bin day', due: due(FRI) }),
  task('school/maths', { title: 'Maths exercises', name: 'Maths 40-42', who: [email('Ella')], due: due('2026-12-03') }),
  task('school/old', { title: 'Old reading log', who: [email('Ella')], due: due('2026-11-28') }),
  task('school/essay', { title: 'History essay', who: [email('Ella')], due: due(FRI), deadline: '2026-12-10' }),
  task('home/parcel', { title: 'Collect parcel', who: [email('Max')], due: due(FRI), done: '2026-12-04T09:00:00Z' }),
  task('home/early', { title: 'Done early', who: [email('Max')], due: due(FRI), done: '2026-12-02T09:00:00Z' }),
];

const family: DaySpace = {
  id: 'family', timezone: 'Europe/London', members, tasks, events: [],
  slots: { 'after-school': '15:30-18:00', evening: '18:00-21:00' }, slotsWeekend: {},
  plans: [
    week('2026-11-W5', { sat: lines('home/vacuum +Max done 11:00') }),
    week('2026-12-W1', {
      mon: lines('music/piano-practice @evening done 18:40'),
      tue: lines('music/piano-practice @evening done 19:00'),
      wed: lines('music/piano-practice @evening', 'money/council-tax +Alex'),
      thu: lines('home/vacuum'),
      fri: lines('music/piano-practice @evening', 'clubs/sparks skipped half term', 'Buy a cake for Grandma +Sam', 'Grandma arrives @18:00 ! +all'),
    }),
    week('2026-12-W2', { wed: lines('school/essay @after-school') }),
  ],
};

const titles = (l: DayEntry[]) => l.map(e => e.name || e.title);

test('day: schedule and to-do of Friday, with carried-over items', () => {
  const day = assembleDay([family], FRI, FRI, { carry: true });
  assert.deepEqual(titles(day.filter(e => e.band === 'schedule')), ['Dentist', 'Grandma arrives', 'Piano practice', 'Vacuum']);
  assert.deepEqual(titles(day.filter(e => e.band === 'todo')), ['Bin day', 'Collect parcel', 'Maths 40-42', 'Buy a cake for Grandma', 'Pay council tax']);
  const by = (t: string) => day.find(e => (e.name || e.title) === t)!;
  assert.equal(by('Dentist').time, '10:00');
  assert.ok(by('Grandma arrives').important);
  assert.equal(by('Grandma arrives').who, 'all');
  assert.deepEqual(by('Piano practice').aim, { done: 2, target: 5, unit: 'count' });
  assert.equal(by('Vacuum').from, '2026-12-03');
  assert.equal(by('Vacuum').lastDone, '2026-11-28');
  assert.deepEqual(by('Vacuum').who, [email('Ella')]); // weekly turns: week 49 is Ella's
  assert.equal(by('Pay council tax').from, '2026-12-02');
  assert.equal(by('Pay council tax').pressure, 'deadline');
  assert.equal(by('Maths 40-42').from, '2026-12-03');
  assert.ok(by('Collect parcel').done);
  assert.equal(by('Bin day').who, null); // not decided: shown in the All column
  assert.deepEqual(by('Buy a cake for Grandma').who, [email('Sam')]);
  // How to mark them done: a one-off task itself; a routine on today's line; a new line for a carried routine.
  assert.deepEqual(by('Bin day').mark, { kind: 'task', space: 'family', id: 'projects/home/bin-day' });
  assert.deepEqual(by('Piano practice').mark, { kind: 'line', space: 'family', period: '2026-12-W1', list: 'fri', index: 0 });
  assert.deepEqual(by('Vacuum').mark, { kind: 'line', space: 'family', period: '2026-12-W1', list: 'fri', what: 'home/vacuum' });
  assert.equal(detailOf(by('Piano practice'), d => d), '2/5 this week');
  assert.equal(detailOf(by('Pay council tax'), d => d.slice(5)), 'from 12-02 · due 12-15');
});

test('day: what is left out', () => {
  const day = titles(assembleDay([family], FRI, FRI, { carry: true }));
  assert.ok(!day.includes('Sparks')); // skipped: half term
  assert.ok(!day.includes('History essay')); // planned for next Wednesday: moved there
  assert.ok(!day.includes('Old reading log')); // no pressure, more than 3 days ago
  assert.ok(!day.includes('Done early'));
  assert.ok(!day.includes('Piano lesson')); // Tuesdays only
  const plain = titles(assembleDay([family], FRI, FRI));
  for (const t of ['Vacuum', 'Pay council tax', 'Maths 40-42']) assert.ok(!plain.includes(t), t); // no carrying: the surface shows those days
});

test('day: recurring times, moved tasks, and the people columns', () => {
  assert.deepEqual(titles(assembleDay([family], '2026-12-01', FRI)), ['Piano lesson', 'Piano practice']);
  const lesson = assembleDay([family], '2026-12-01', FRI)[0]!;
  assert.equal(lesson.time, '17:00');
  assert.deepEqual(lesson.mark, { kind: 'line', space: 'family', period: '2026-12-W1', list: 'tue', what: 'music/piano-lesson' });
  assert.deepEqual(titles(assembleDay([family], '2026-12-09', FRI)), ['History essay']);
  const day = assembleDay([family], FRI, FRI, { carry: true });
  assert.deepEqual(titles(day.filter(forAll)), ['Grandma arrives', 'Bin day']);
  assert.deepEqual(titles(day.filter(e => concernsMember(e, email('Ella')))), ['Grandma arrives', 'Piano practice', 'Vacuum', 'Bin day', 'Maths 40-42']);
  assert.deepEqual(titles(day.filter(e => concernsMember(e, email('Max')))), ['Grandma arrives', 'Bin day', 'Collect parcel']);
});

test('day: a task from its start to its deadline, and items planned until a date', () => {
  const hw = task('school/homework', { title: 'Homework', who: [email('Ella')], due: due('2026-11-30'), deadline: FRI });
  const lessons = task('music/drums', { title: 'Drums', who: [email('Max')], at: 'every thu 17:00', until: '2026-12-02' });
  const sp: DaySpace = { ...family, tasks: [hw, lessons], plans: [] };
  const wed = assembleDay([sp], '2026-12-02', '2026-12-02', { carry: true }).find(e => e.title === 'Homework')!;
  assert.equal(detailOf(wed, d => d), 'from 2026-11-30 · due 2026-12-04'); // carried from its start, every day
  const fri = assembleDay([sp], FRI, FRI).find(e => e.title === 'Homework')!; // also without carrying (the week view)
  assert.equal(detailOf(fri, d => d), 'from 2026-11-30 · due today');
  assert.equal(assembleDay([sp], '2026-12-03', FRI).some(e => e.title === 'Drums'), false); // after until
  assert.equal(assembleDay([sp], '2026-11-26', FRI).some(e => e.title === 'Drums'), true);
});
