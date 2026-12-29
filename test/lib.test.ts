import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, findDue, parseDue, nextDueDate, ymd } from '../shared/dates.ts';
import { parseQuickAdd } from '../shared/quickadd.ts';
import { byOrder, byUrgency, effectivePriority } from '../shared/model.ts';
import { slugify, rewriteLinks, stampToIso, normStamp } from '../server/format.ts';
import { parseYaml, dumpYaml } from '../server/yaml.ts';
import { parseTask, serializeTask } from '../server/kinds/task.ts';
import { parseAt, atOn, parseAim, parseCadence, parseDays, parseEffort, rhythmOf, pressureOf, isRoutine, weekOf, weekDates, periodKind, periodRange, periodOf, periodLabel, shiftPeriod, weekCount } from '../shared/rhythm.ts';
import { parseCsv, importTodoist, todoistToFiles } from '../scripts/import-todoist.ts';
import { check } from '../scripts/validate.ts';
import { parseSize } from '../shared/model.ts';
import type { Rankable } from '../shared/model.ts';
import type { TaskFile } from '../server/types.ts';

const FRI = new Date(2026, 10, 27); // Friday 27 Nov 2026

test('dates: EN and RU phrases', () => {
  const d = (s: string) => parseDue(s, FRI)?.date;
  assert.equal(d('tomorrow'), '2026-11-28');
  assert.equal(d('завтра в 10'), '2026-11-28T10:00');
  assert.equal(d('next week'), '2026-11-30');
  assert.equal(d('через 3 дня'), '2026-11-30');
  assert.equal(d('3.12'), '2026-12-03');
  assert.equal(d('27 nov'), '2026-11-27');
  assert.equal(d('fri at 5pm'), '2026-11-27T17:00');
  assert.equal(d('в понедельник'), '2026-11-30');
});

test('dates: recurrence', () => {
  assert.equal(parseDue('every 25th', FRI)!.date, '2026-12-25');
  assert.equal(nextDueDate({ date: '2026-10-25', string: 'every 25th', recurring: true }, FRI), '2026-12-25');
  assert.equal(nextDueDate({ date: '2026-11-27T09:00', string: 'every day at 9', recurring: true }, FRI), '2026-11-28T09:00');
  assert.equal(nextDueDate({ date: '2026-11-27', string: 'every workday', recurring: true }, FRI), '2026-11-30');
  assert.equal(nextDueDate({ date: '2026-12-01', string: 'every Dec 1', recurring: true }, new Date(2026, 11, 1)), '2027-12-01');
  assert.equal(nextDueDate({ date: '2026-11-20', string: 'every! 3 days', recurring: true }, FRI), '2026-11-30');
});

test('quick add: tokens do not swallow each other', () => {
  const projects = [{ key: 'h', name: 'Home', sections: [{ key: 's', name: 'Calls' }] }, { key: 'b', name: 'Shop.Example' }];
  const r = parseQuickAdd('Call mom tomorrow at 10 #Home /Calls p1 {5 dec}', { projects, today: FRI });
  assert.equal(r.title, 'Call mom');
  assert.equal(r.due!.date, '2026-11-28T10:00');
  assert.equal(r.project!.key, 'h');
  assert.equal(r.section!.key, 's');
  assert.equal(r.priority, 1);
  assert.equal(r.deadline, '2026-12-05');
  assert.deepEqual(r.tokens.map(t => t.type), ['date', 'project', 'section', 'priority', 'deadline']);
  assert.equal(parseQuickAdd('Pay #Shop.Example', { projects }).project!.key, 'b');
  assert.equal(parseQuickAdd('Call tomorrow', { today: FRI, skip: ['date'] }).title, 'Call tomorrow');
});

test('slugs: transliteration, punctuation, length, reserved names', () => {
  assert.equal(slugify('Купить молоко!'), 'kupit-moloko');
  assert.equal(slugify('Pay council tax (Dec)'), 'pay-council-tax-dec');
  assert.equal(slugify('Шьём костюм, ч.2'), 'shem-kostyum-ch2');
  assert.equal(slugify('Café déjà vu 🎉'), 'cafe-deja-vu');
  assert.equal(slugify('README'), 'readme-1');
  assert.equal(slugify('Project'), 'project-1');
  assert.equal(slugify('!!!'), 'task');
  assert.equal(slugify('?', 'project'), 'project');
  const long = slugify('word '.repeat(20));
  assert.ok(long.length <= 60 && !long.endsWith('-') && long.endsWith('word'));
});

test('yaml subset: block and flow values, block text, quoting round trip', () => {
  const text = 'title: "Re: call"\nsections: [Plan, "In, progress"]  # comment\nmembers:\n  - email: a@b.c\n    role: owner\nn: 3\nflag: true\nnotes: |\n  one\n\n  two # not a comment\ncomments:\n  - Alex, 2026-11-27 15:02: Called, waiting.\n  - Sam, 2026-11-28 09:10: |\n      Line 1\n      Line 2\nurl: https://x.y/a#b\n';
  const y = parseYaml(text);
  assert.deepEqual(y, {
    title: 'Re: call', sections: ['Plan', 'In, progress'], members: [{ email: 'a@b.c', role: 'owner' }], n: 3, flag: true,
    notes: 'one\n\ntwo # not a comment\n',
    comments: [{ 'Alex, 2026-11-27 15:02': 'Called, waiting.' }, { 'Sam, 2026-11-28 09:10': 'Line 1\nLine 2\n' }],
    url: 'https://x.y/a#b',
  });
  assert.deepEqual(parseYaml(dumpYaml(y)), y);
  assert.equal(dumpYaml({ a: 'true', b: '12', c: 'x # y', d: 'plain text', e: 'p: q' }), 'a: "true"\nb: "12"\nc: "x # y"\nd: plain text\ne: "p: q"\n');
  assert.throws(() => parseYaml('a: 1\n  b: 2\n'), /line 2/);
});

test('dates: local stamps in files, ISO in the API', () => {
  assert.equal(stampToIso('2026-07-01 10:00', 'Europe/London'), '2026-07-01T09:00:00Z');
  assert.equal(stampToIso('2026-11-27', 'Europe/Moscow'), '2026-11-26T21:00:00Z');
  assert.equal(normStamp('2026-11-23T10:21:00Z', 'Europe/London'), '2026-11-23 10:21');
  assert.equal(normStamp('2026-07-23T10:21:59', 'Europe/London'), '2026-07-23 10:21');
  assert.equal(normStamp('25 Sep'), null);
});

test('task file: content only, round trip', () => {
  const text = 'title: Refill\ndue: 2026-12-20 10:00\nrepeat: every 25th\npriority: p2\ndone: 2026-11-27 17:00\nnotes: |\n  Notes.\n\n  - [ ] call\ncomments:\n  - Alex, 2026-11-27 15:02: Called.\n';
  const t = parseTask(text, 'inbox/refill');
  assert.equal(t.due, '2026-12-20T10:00');
  assert.equal(t.priority, 2);
  assert.equal(t.description, 'Notes.\n\n- [ ] call');
  assert.deepEqual(t.comments, [{ at: '2026-11-27 15:02', author: 'Alex', text: 'Called.' }]);
  assert.equal(serializeTask(t), text);
  t.comments.push({ at: '2026-11-28 09:00', author: 'Sam', text: 'ok\nsee you' });
  t.priority = 4;
  t.done = null;
  assert.equal(serializeTask(t), 'title: Refill\ndue: 2026-12-20 10:00\nrepeat: every 25th\nnotes: |\n  Notes.\n\n  - [ ] call\ncomments:\n  - Alex, 2026-11-27 15:02: Called.\n  - Sam, 2026-11-28 09:00: |\n      ok\n      see you\n');
  assert.equal(parseTask('', 'inbox/fix-the-sink').title, 'fix the sink');
  assert.equal(parseTask('title: x\npriority: 1\n', 'inbox/x').priority, 1);
  assert.throws(() => parseTask('title: x\ndue: someday\n', 'inbox/x'), /due/);
});

test('task file: who is not decided, All, one name or a list', () => {
  assert.equal(parseTask('title: x\n', 'inbox/x').who, null);
  assert.equal(parseTask('title: x\nwho: all\n', 'inbox/x').who, 'all');
  assert.deepEqual(parseTask('title: x\nwho: Sam\n', 'inbox/x').who, ['Sam']);
  const t = parseTask('title: x\nwho: [Sam, Robin, Sam]\n', 'inbox/x');
  assert.deepEqual(t.who, ['Sam', 'Robin']);
  assert.equal(serializeTask(t), 'title: x\nwho: [Sam, Robin]\n');
  t.who = ['Sam'];
  assert.equal(serializeTask(t), 'title: x\nwho: Sam\n');
  t.who = 'all';
  assert.equal(serializeTask(t), 'title: x\nwho: All\n');
  t.who = null;
  assert.equal(serializeTask(t), 'title: x\n');
  assert.equal(serializeTask({ title: 'x' } as TaskFile), 'title: x\n'); // a new task without the field
});

test('task file: rhythm fields keep their text, also when it does not parse', () => {
  const text = 'title: Vacuum the flat\nname: Vacuum\nwho: [Max, Ella]\ncadence: weekly\ndays: [sat, sun]\nslot: morning\neffort: 45m\nrotate: weekly\n';
  const t = parseTask(text, 'projects/home/vacuum');
  assert.equal(serializeTask(t), text);
  const r = rhythmOf(t);
  assert.equal(r.cadence, 7);
  assert.deepEqual(r.days, ['sat', 'sun']);
  assert.equal(r.effort, 45);
  assert.equal(pressureOf(r), 'cadence');
  assert.ok(isRoutine(r));
  const odd = 'title: x\naim: lots\ndays: weekdays\n';
  const u = parseTask(odd, 'inbox/x');
  assert.equal(serializeTask(u), odd); // kept as written
  assert.equal(rhythmOf(u).aim, null); // and ignored
  assert.deepEqual(rhythmOf(u).days, ['mon', 'tue', 'wed', 'thu', 'fri']);
  assert.equal(pressureOf(rhythmOf(u)), 'none');
});

test('task file: size is S, M or L, written only when set', () => {
  const text = 'title: Read the papers\npriority: p2\nsize: L\n';
  const t = parseTask(text, 'projects/study/read-the-papers');
  assert.equal(t.size, 'L');
  assert.equal(serializeTask(t), text); // in file order: after priority
  assert.equal(parseSize(t.size), 'L');
  t.size = null;
  assert.equal(serializeTask(t), 'title: Read the papers\npriority: p2\n'); // cleared: no line
  assert.equal(parseTask('title: x\n', 'inbox/x').size, null);
  assert.equal(parseSize(null), null);
  // Longer spellings read, and are written back as the letter.
  assert.equal(parseTask('title: x\nsize: small\n', 'inbox/x').size, 'S');
  assert.equal(serializeTask(parseTask('title: x\nsize: m\n', 'inbox/x')), 'title: x\nsize: M\n');
  // Anything else stays in the file for a person to fix, and counts as no size.
  const odd = 'title: x\nsize: XXL\n';
  assert.equal(serializeTask(parseTask(odd, 'inbox/x')), odd);
  assert.equal(parseSize(parseTask(odd, 'inbox/x').size), null);
});

test('rhythm: at, aim, cadence, effort, days', () => {
  const lesson = parseAt('every tue 17:00')!;
  assert.equal(atOn(lesson, '2026-12-01'), '17:00'); // a Tuesday
  assert.equal(atOn(lesson, '2026-12-02'), null);
  assert.equal(atOn(parseAt('2026-12-03 10:00')!, '2026-12-03'), '10:00');
  assert.equal(atOn(parseAt('every thu')!, '2026-12-03'), '');
  assert.equal(atOn(parseAt('every 31st 9:30')!, '2026-11-30'), '09:30'); // the last day of a short month
  assert.equal(parseAt('every other tue 17:00'), null); // needs a start date
  assert.equal(parseAt('every! 3 days'), null);
  assert.equal(parseAt('every 2026'), null);
  assert.deepEqual(parseAim('5x/week'), { count: 5 });
  assert.deepEqual(parseAim('3h/week'), { minutes: 180 });
  assert.deepEqual(parseAim('5 times a week'), { count: 5 });
  assert.equal(parseAim('often'), null);
  assert.equal(parseCadence('4 days'), 4);
  assert.equal(parseCadence('2 weeks'), 14);
  assert.equal(parseCadence('sometimes'), null);
  assert.equal(parseEffort('1h30m'), 90);
  assert.equal(parseEffort('1.5h'), 90);
  assert.equal(parseEffort('45 min'), 45);
  assert.equal(parseEffort('45'), null);
  assert.deepEqual(parseDays(['Fri', 'mon']), ['mon', 'fri']);
  assert.equal(parseDays(['someday']), null);
});

test('periods: weeks by their Sunday, months, seasons, years, life', () => {
  assert.equal(weekOf('2026-12-28'), '2027-01-W1');
  assert.equal(weekOf('2027-01-03'), '2027-01-W1');
  assert.equal(weekOf('2027-01-04'), '2027-01-W2');
  assert.equal(weekOf('2026-11-30'), '2026-12-W1');
  assert.equal(weekOf('2026-11-29'), '2026-11-W5'); // November 2026 has five Sundays
  assert.deepEqual(weekDates('2027-01-W1'), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
  assert.deepEqual(['2027-01-W1', '2027-01', '2027-winter', '2027', 'life'].map(periodKind), ['week', 'month', 'season', 'year', 'life']);
  for (const x of ['2026-W49', '2026-13', '2026-00', '2027-02-W5', '2027-01-W6', '2027-01-W0', '2027-Winter', '27', '', 'x']) assert.equal(periodKind(x), null, x);
  assert.equal(periodKind('2027-01-W5'), 'week'); // 31 January is a Sunday
  assert.deepEqual(periodRange('2027-winter'), { from: '2026-12-01', to: '2027-02-28' });
  assert.deepEqual(periodRange('2028-winter'), { from: '2027-12-01', to: '2028-02-29' });
  assert.deepEqual(periodRange('2027-autumn'), { from: '2027-09-01', to: '2027-11-30' });
  assert.deepEqual(['week', 'month', 'season', 'year', 'life'].map(k => periodOf(k as 'week', '2026-12-30')), ['2027-01-W1', '2026-12', '2027-winter', '2026', 'life']);
  assert.deepEqual([shiftPeriod('2027-01-W1', -1), shiftPeriod('2027-01-W1', 5), shiftPeriod('2027-winter', -1), shiftPeriod('2026-12', 2), shiftPeriod('life', 1)], ['2026-12-W4', '2027-02-W1', '2026-autumn', '2027-02', 'life']);
});

test('periods: every day of several years is in its week and in its period of every kind', () => {
  for (let d = new Date(2025, 11, 1); d < new Date(2031, 1, 1); d = addDays(d, 1)) {
    const date = ymd(d);
    assert.equal(weekDates(weekOf(date))[(d.getDay() + 6) % 7], date);
    for (const k of ['week', 'month', 'season', 'year'] as const) {
      const id = periodOf(k, date), r = periodRange(id)!;
      assert.ok(periodKind(id) === k && r.from <= date && date <= r.to, `${k} ${date}: ${id}`);
    }
  }
});

test('periods: labels name the year only when it is another one', () => {
  const at = (today: string) => (id: string) => periodLabel(id, today);
  assert.deepEqual(['2027-02-W2', '2027-01', '2027-winter', '2027', 'life', '2028-02-W1', '2026-12'].map(at('2027-02-10')), ['W2 Feb', 'January', 'Winter', '2027', 'Life', 'W1 Feb 2028', 'December 2026']);
  assert.deepEqual(['2027-01-W1', '2027-winter', '2027-01-W2'].map(at('2026-12-29')), ['W1 Jan', 'Winter', 'W2 Jan 2027']); // today is in the first two
});

test('turns: the week count equals the ISO week in 2026 and goes on after it', () => {
  const isoWeek = (d: Date) => { const thu = addDays(d, 3 - ((d.getDay() + 6) % 7)); return { year: thu.getFullYear(), week: 1 + Math.floor((Date.UTC(thu.getFullYear(), thu.getMonth(), thu.getDate()) - Date.UTC(thu.getFullYear(), 0, 1)) / 864e5 / 7) }; };
  for (let d = new Date(2025, 11, 29); d < new Date(2027, 0, 4); d = addDays(d, 1)) assert.deepEqual(isoWeek(d), { year: 2026, week: weekCount(ymd(d)) });
  assert.deepEqual(['2027-01-03', '2027-01-04', '2027-01-31', '2027-02-01'].map(weekCount), [53, 54, 57, 58]);
});

test('links: rewrite the moved item and everything under it', () => {
  assert.equal(rewriteLinks('[[projects/a/x|X]] [[projects/a]] [[projects/ab]]', 'projects/a', 'projects/b'), '[[projects/b/x|X]] [[projects/b]] [[projects/ab]]');
});

test('ordering: effective priority from the deadline or due date, then file name', () => {
  const today = '2026-11-27';
  const t = (id: string, x: Rankable = {}) => ({ id: 'inbox/' + id, priority: 4, ...x });
  const ep = (x: Rankable) => effectivePriority(x, today);
  assert.equal(ep(t('a', { due: { date: '2026-11-28T10:00' } })), 1); // tomorrow
  assert.equal(ep(t('a', { due: { date: '2026-11-20' } })), 1); // a week overdue: still urgent
  assert.equal(ep(t('a', { due: { date: '2026-11-19' } })), 4); // ignored for more than a week
  assert.equal(ep(t('a', { due: { date: '2026-11-30' } })), 2);
  assert.equal(ep(t('a', { due: { date: '2026-12-04' } })), 3);
  assert.equal(ep(t('a', { due: { date: '2026-12-30' } })), 4);
  assert.equal(ep(t('a', { due: { date: '2026-11-27' }, deadline: '2026-12-31' })), 4); // the deadline wins
  assert.equal(ep(t('a', { priority: 2, due: { date: '2026-12-04' } })), 2);
  const list = [t('b'), t('c', { priority: 1 }), t('a'), t('d', { deadline: '2026-11-29' })];
  assert.deepEqual(list.sort(byUrgency(today)).map(x => x.id.slice(6)), ['c', 'd', 'a', 'b']);
  const ps = [{ name: 'Zed' }, { name: 'B', order: 2 }, { name: 'Alpha' }, { name: 'C', order: 1 }];
  assert.deepEqual(ps.sort(byOrder).map(x => x.name), ['C', 'B', 'Alpha', 'Zed']);
});

test('csv + import mapping', () => {
  const csv = '﻿TYPE,CONTENT,DESCRIPTION,ICON,IS_COLLAPSED,PRIORITY,INDENT,AUTHOR,RESPONSIBLE,DATE,DATE_LANG,TIMEZONE,DURATION,DURATION_UNIT,DEADLINE\n'
    + 'meta,view_style=list,,,,,,,,,,,,,\n,,,,,,,,,,,,,,\nsection,S1,,,True,,,,,,,,,,\n'
    + 'task,"Pay, ""now""",desc,,,1,1,A (1),,20 Nov,en,Europe/London,,,2026-12-01\n'
    + 'task,Sub,,,,4,2,,,every 25th,en,,,,\nnote,"multi\nline",,,,,,Alex (123),,2026-11-02T13:49:30.825000Z,,,,,\n';
  assert.equal(parseCsv(csv)[3].CONTENT, 'Pay, "now"');
  const r = importTodoist({ csvFiles: [{ name: 'Home [P1].csv', text: csv }], tree: { projects: [{ id: 'P1', name: 'Home', color: 'teal', parent: null }] }, exportAt: '2026-11-23T10:21:00Z' });
  const [pay, sub] = r.tasks;
  assert.equal(pay.due!.date, '2026-11-20');
  assert.equal(pay.deadline, '2026-12-01');
  assert.equal(pay.priority, 1);
  assert.equal(pay.sectionId, r.sections[0].id);
  assert.equal(r.sections[0].collapsed, true);
  assert.equal(sub.parentId, pay.id);
  assert.equal(sub.due!.recurring, true);
  assert.deepEqual(sub.comments[0], { text: 'multi\nline', author: 'Alex', postedAt: '2026-11-02T13:49:30Z' });
  // ... written as v3 files: sub-task in a folder next to its parent, section by name, no dates
  // from the import (a backup has none worth keeping)
  const { files } = todoistToFiles(r, { space: { timezone: 'Europe/London' }, now: new Date('2026-11-24T00:00:00Z') });
  const byPath = Object.fromEntries(files.map(f => [f.path, f.text]));
  assert.deepEqual(Object.keys(byPath).sort(), ['projects/home/pay-now.yaml', 'projects/home/pay-now/sub.yaml', 'projects/home/project.yaml']);
  assert.equal(byPath['projects/home/project.yaml'], 'title: Home\ncolor: teal\nsections: [S1]\ncollapsed_sections: [S1]\n');
  assert.equal(byPath['projects/home/pay-now.yaml'], 'title: Pay, "now"\ndue: 2026-11-20\npriority: p1\nsection: S1\ndeadline: 2026-12-01\nsource: Todoist\nnotes: desc\n');
  assert.equal(byPath['projects/home/pay-now/sub.yaml'], 'title: Sub\ndue: 2026-11-25\nrepeat: every 25th\nsource: Todoist\ncomments:\n  - Alex, 2026-11-02 13:49: |\n      multi\n      line\n');
});

test('schema check', () => {
  const schema = { type: 'object', required: ['a'], properties: { a: { enum: [1, 2] } }, additionalProperties: false };
  assert.deepEqual(check(schema, { a: 1 }), []);
  assert.equal(check(schema, { a: 3, b: 1 }).length, 2);
});

test('safety: hostile names and YAML keys are refused', async () => {
  const { SAFE_NAME } = await import('../server/store.ts');
  for (const ok of ['pay-rent', 'kupit-moloko', 'a.b_c', 'Фильмы']) assert.ok(SAFE_NAME.test(ok), ok);
  for (const bad of ['"><img src=x>', 'a b', '.hidden', '-x', "it's", 'a<b']) assert.ok(!SAFE_NAME.test(bad), bad);
  assert.throws(() => parseYaml('__proto__:\n  polluted: 1\n'), /not allowed/);
  assert.throws(() => parseYaml('a: {__proto__: 1}\n'), /not allowed/);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('markdown: code inside a link (a commit in a report)', async () => {
  const { mdInline } = await import('../ui/markup.ts');
  assert.equal(mdInline('[`abc1234`](https://github.com/a/b)'), '<a href="https://github.com/a/b" target="_blank" rel="noopener"><code>abc1234</code></a>');
});
