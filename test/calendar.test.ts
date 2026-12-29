// Calendars as a source: recurrence rules, iCal and Google events to files, the sync, and events
// in the day assembly (docs/storage-format.md, Calendar events).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startsOn, startsBetween, parseRule, occursFrom } from '../shared/recur.ts';
import { rawFromIcs, rawFromGoogle, eventsFrom, applyCalendar, keepFrom } from '../server/calendar.ts';
import { parseEvent, serializeEvent } from '../server/kinds/event.ts';
import { assembleDay, detailOf, type DaySpace } from '../shared/day.ts';
import { Space } from '../server/store.ts';
import type { CalEvent, Plan } from '../shared/types.ts';
import type { SpaceFile } from '../server/types.ts';

test('recur: weekly, monthly by weekday, count, until, interval, exceptions', () => {
  assert.ok(startsOn('FREQ=WEEKLY;BYDAY=MO,WE', '2026-11-30', '2026-12-02'));
  assert.ok(!startsOn('FREQ=WEEKLY;BYDAY=MO,WE', '2026-11-30', '2026-12-03'));
  assert.ok(!startsOn('FREQ=WEEKLY;BYDAY=MO,WE', '2026-11-30', '2026-12-02', ['2026-12-02']));
  assert.deepEqual(startsBetween('FREQ=WEEKLY;INTERVAL=2', '2026-12-04', '2026-12-01', '2026-12-31'), ['2026-12-04', '2026-12-18']);
  assert.deepEqual(startsBetween('FREQ=MONTHLY;BYDAY=2TU', '2026-01-13', '2026-11-01', '2027-01-31'), ['2026-11-10', '2026-12-08', '2027-01-12']);
  assert.deepEqual(startsBetween('FREQ=MONTHLY;BYDAY=-1FR', '2026-01-30', '2026-12-01', '2026-12-31'), ['2026-12-25']);
  assert.deepEqual(startsBetween('FREQ=DAILY;COUNT=3', '2026-12-04', '2026-12-01', '2026-12-31'), ['2026-12-04', '2026-12-05', '2026-12-06']);
  assert.deepEqual(startsBetween('FREQ=DAILY;UNTIL=20261206T235959Z', '2026-12-04', '2026-12-01', '2026-12-31'), ['2026-12-04', '2026-12-05', '2026-12-06']);
  assert.ok(startsOn('FREQ=YEARLY', '2010-03-14', '2027-03-14'));
  assert.ok(startsOn('FREQ=MONTHLY;BYMONTHDAY=-1', '2026-01-31', '2026-02-28'));
  assert.equal(parseRule('FREQ=WEEKLY;BYSETPOS=1'), null);
  assert.ok(startsOn('FREQ=WEEKLY;BYSETPOS=1', '2026-12-04', '2026-12-04')); // not understood: the first date only
  assert.ok(!startsOn('FREQ=WEEKLY;BYSETPOS=1', '2026-12-04', '2026-12-11'));
  // occurrences from a date on, with no upper limit
  assert.ok(occursFrom('FREQ=WEEKLY', '2020-01-06', '2030-01-01'));
  assert.ok(occursFrom('FREQ=YEARLY;COUNT=3', '2026-03-01', '2028-01-01'));
  assert.ok(!occursFrom('FREQ=YEARLY;COUNT=3', '2026-03-01', '2028-03-02'));
  assert.ok(!occursFrom('FREQ=DAILY;UNTIL=20261206', '2026-12-01', '2026-12-07'));
  assert.ok(!occursFrom(null, '2026-12-01', '2026-12-02'));
});

const space: SpaceFile = {
  name: 'Family', timezone: 'Europe/London', color: 'grey', plan: 'week', slots: {}, slots_weekend: {}, extra: {},
  members: [{ email: 'a@x.y', name: 'Alex', role: 'owner' }, { email: 'k@x.y', name: 'Ella', role: 'editor' }],
} as unknown as SpaceFile;
const cal = { space: 'family', id: 'family', url: 'https://example.invalid/x.ics' };
const TODAY = '2026-12-04';

const ICS = [
  'BEGIN:VCALENDAR', 'VERSION:2.0',
  'BEGIN:VTIMEZONE', 'TZID:America/New_York', 'END:VTIMEZONE',
  // weekly piano lesson; one cancelled date, one moved occurrence
  'BEGIN:VEVENT', 'UID:piano@x', 'SUMMARY:Ella piano lesson', 'DTSTART;TZID=Europe/London:20261106T163000', 'DTEND;TZID=Europe/London:20261106T171500',
  'RRULE:FREQ=WEEKLY;BYDAY=FR', 'EXDATE;TZID=Europe/London:20261218T163000', 'LOCATION:Music school\\, room 2',
  'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:ignored', 'END:VALARM', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:piano@x', 'RECURRENCE-ID;TZID=Europe/London:20261211T163000', 'SUMMARY:Ella piano lesson (moved)',
  'DTSTART;TZID=Europe/London:20261210T170000', 'DTEND;TZID=Europe/London:20261210T174500', 'END:VEVENT',
  // all day, three days (DTEND is exclusive)
  'BEGIN:VEVENT', 'UID:visit@x', 'SUMMARY:Grandma visiting', 'DTSTART;VALUE=DATE:20261204', 'DTEND;VALUE=DATE:20261207', 'END:VEVENT',
  // a time in New York, an attendee who is a member, a folded line
  'BEGIN:VEVENT', 'UID:call@x', 'SUMMARY:Call with ', ' the bank', 'DTSTART;TZID=America/New_York:20261205T090000', 'DURATION:PT30M',
  'ATTENDEE;CN=Alex:mailto:A@x.y', 'END:VEVENT',
  // long past, and cancelled: left out
  'BEGIN:VEVENT', 'UID:old@x', 'SUMMARY:Old', 'DTSTART:20250101T100000Z', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:off@x', 'SUMMARY:Off', 'STATUS:CANCELLED', 'DTSTART:20261205T100000Z', 'END:VEVENT',
  'END:VCALENDAR', '',
].join('\r\n');

test('calendar: iCal events become event files in local time', () => {
  const ev = eventsFrom(rawFromIcs(ICS, space.timezone), cal, space, TODAY);
  const by = (t: string) => ev.find(e => e.title === t)!;
  assert.deepEqual(ev.map(e => e.title).sort(), ['Call with the bank', 'Ella piano lesson', 'Ella piano lesson (moved)', 'Grandma visiting']);
  const piano = by('Ella piano lesson');
  assert.equal(piano.start, '2026-11-06 16:30');
  assert.equal(piano.end, '2026-11-06 17:15');
  assert.equal(piano.repeat, 'FREQ=WEEKLY;BYDAY=FR');
  assert.deepEqual(piano.except, ['2026-12-11', '2026-12-18']);
  assert.deepEqual(piano.who, ['Ella']);
  assert.equal(piano.location, 'Music school, room 2');
  assert.equal(by('Ella piano lesson (moved)').id, 'family:piano@x#2026-12-11');
  assert.deepEqual(by('Grandma visiting'), { ...by('Grandma visiting'), start: '2026-12-04', end: '2026-12-06', who: null });
  assert.equal(by('Call with the bank').start, '2026-12-05 14:00'); // 09:00 in New York
  assert.equal(by('Call with the bank').end, '2026-12-05 14:30');
  assert.deepEqual(by('Call with the bank').who, ['Alex']);
  assert.equal(piano.path, 'sources/calendar/family/2026-11-06-ella-piano-lesson');
  assert.equal(by('Ella piano lesson (moved)').path, 'sources/calendar/family/2026-12-10-ella-piano-lesson-moved');
  // the file round trip
  assert.deepEqual(parseEvent(serializeEvent(piano), piano.path), piano);
  assert.equal(serializeEvent(by('Grandma visiting')), `id: family:visit@x\ntitle: Grandma visiting\nstart: 2026-12-04\nend: 2026-12-06\n`);
});

test('calendar: Google Calendar API events', () => {
  const ev = eventsFrom(rawFromGoogle([
    { id: 'abc', status: 'confirmed', summary: 'Swimming', start: { dateTime: '2026-12-05T10:00:00Z' }, end: { dateTime: '2026-12-05T11:00:00Z' },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=SA', 'EXDATE;TZID=Europe/London:20261212T100000'], htmlLink: 'https://calendar.google.com/x' },
    { id: 'abc_20261219', recurringEventId: 'abc', status: 'cancelled', originalStartTime: { dateTime: '2026-12-19T10:00:00Z' } },
    { id: 'day', status: 'confirmed', summary: 'Inset day', start: { date: '2026-12-07' }, end: { date: '2026-12-08' } },
  ], space.timezone), { ...cal, who: 'All' }, space, TODAY);
  assert.deepEqual(ev.map(e => [e.title, e.start, e.end, e.except, e.who]), [
    ['Swimming', '2026-12-05 10:00', '2026-12-05 11:00', ['2026-12-12', '2026-12-19'], 'all'],
    ['Inset day', '2026-12-07', null, [], 'all'],
  ]);
});

const toApi = (e: ReturnType<typeof eventsFrom>[number]): CalEvent => ({ ...e, who: e.who === 'all' || e.who === null ? e.who : e.who.map(n => (n === 'Ella' ? 'k@x.y' : 'a@x.y')) });

test('calendar: events on their days; done and skipped through plan lines', () => {
  const events = eventsFrom(rawFromIcs(ICS, space.timezone), cal, space, TODAY).map(toApi);
  const piano = events.find(e => e.title === 'Ella piano lesson')!;
  const plan = (days: Plan['days']): Plan => ({ space: 'family', period: '2026-12-W2', kind: 'week', exists: true, status: null, note: null, days, todo: [], doing: [], done: [], review: null, comments: [] });
  const sp = (plans: Plan[] = []): DaySpace => ({ id: 'family', timezone: 'Europe/London', members: space.members, slots: {}, slotsWeekend: {}, tasks: [], plans, events });
  const titles = (d: string, s = sp()) => assembleDay([s], d, TODAY, { carry: true }).map(e => `${e.time ?? '-'} ${e.title}`);
  assert.deepEqual(titles('2026-12-04'), ['- Grandma visiting', '16:30 Ella piano lesson']);
  assert.deepEqual(titles('2026-12-05'), ['- Grandma visiting', '14:00 Call with the bank']); // not carried over
  assert.deepEqual(titles('2026-12-10'), ['17:00 Ella piano lesson (moved)']);
  assert.deepEqual(titles('2026-12-11'), []);
  const fri = assembleDay([sp()], '2026-12-04', TODAY);
  assert.equal(detailOf(fri[0]!, d => d), 'until 2026-12-06');
  assert.equal(detailOf({ ...fri[1]!, time: null }, d => d), 'till 17:15 · Music school, room 2');
  assert.deepEqual(fri[1]!.mark, { kind: 'line', space: 'family', period: '2026-12-W1', list: 'fri', what: piano.path });
  const line = (what: string, done: string | null, skipped: string | null) => ({ what, link: true, at: null, who: [], effort: null, key: false, done, skipped, note: null });
  const marked = sp([{ ...plan({ fri: [line(piano.path, '17:20', null)] }), period: '2026-12-W1' }]);
  const done = assembleDay([marked], '2026-12-04', TODAY).find(e => e.event?.path === piano.path)!;
  assert.ok(done.done);
  assert.equal(done.time, '16:30');
  const skipped = sp([{ ...plan({ fri: [line(piano.path, null, 'ill')] }), period: '2026-12-W1' }]);
  assert.deepEqual(titles('2026-12-04', skipped), ['- Grandma visiting']);
});

test('calendar: the sync writes, keeps names, and removes what is gone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-cal-'));
  fs.writeFileSync(path.join(dir, 'space.yaml'), 'name: Family\ntimezone: Europe/London\nmembers:\n  - email: a@x.y\n    name: Alex\n    role: owner\n  - email: k@x.y\n    name: Ella\n    role: editor\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: dir });
  const S = await new Space({ id: 'family', path: dir }, { gitAuthor: { name: 't', email: 't@t' } }).load();
  const log = () => execFileSync('git', ['log', '--format=%s'], { cwd: dir, encoding: 'utf8' }).trim().split('\n');
  const dentist = (uid: string, day: string) => rawFromIcs(['BEGIN:VCALENDAR', 'BEGIN:VEVENT', `UID:${uid}`, 'SUMMARY:Dentist', `DTSTART:${day}T100000Z`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'), 'Europe/London');
  const raws = [...rawFromIcs(ICS, 'Europe/London'), ...dentist('d1@x', '20261208'), ...dentist('d2@x', '20261215')];
  assert.deepEqual(await applyCalendar(S, cal, raws, TODAY), { added: 6, changed: 0, removed: 0, cleared: 0 });
  assert.equal(log()[0], 'Calendar family: 6 new');
  assert.deepEqual([...S.data.events.keys()].map(p => p.split('/').pop()).sort(),
    ['2026-11-06-ella-piano-lesson', '2026-12-04-grandma-visiting', '2026-12-05-call-with-the-bank', '2026-12-08-dentist', '2026-12-10-ella-piano-lesson-moved', '2026-12-15-dentist']);
  assert.deepEqual(await applyCalendar(S, cal, raws, TODAY), { added: 0, changed: 0, removed: 0, cleared: 0 });
  assert.equal(log().length, 2); // nothing changed: no commit
  // a person names an event; the sync keeps the name, and the path when the title changes
  const visit = [...S.data.events.values()].find(e => e.title === 'Grandma visiting')!;
  // (and sets who it is for, as PATCH /api/events does: the file rewritten with serializeEvent)
  fs.writeFileSync(path.join(dir, visit.path + '.yaml'), serializeEvent({ ...parseEvent(fs.readFileSync(path.join(dir, visit.path + '.yaml'), 'utf8'), visit.path), name: 'Grandma', who: ['Ella'] }));
  fs.mkdirSync(path.join(dir, 'plan'));
  fs.writeFileSync(path.join(dir, 'plan/2026-12-W1.yaml'), `sat:\n  - ${visit.path} done 10:00\n`);
  await S.load();
  const renamed = raws.map(r => (r.uid === 'visit@x' ? { ...r, title: 'Grandma and Grandpa visiting' } : r)).filter(r => r.uid !== 'call@x');
  assert.deepEqual(await applyCalendar(S, cal, renamed, TODAY), { added: 0, changed: 1, removed: 1, cleared: 0 });
  assert.equal(log()[0], 'Calendar family: 1 changed, 1 removed');
  const after = S.data.events.get('sources/calendar/family/2026-12-04-grandma-and-grandpa-visiting')!; // renamed with its title
  assert.equal(after.id, visit.id);
  assert.equal(after.name, 'Grandma');
  assert.deepEqual(after.who, ['Ella']); // who someone set survives the sync
  assert.ok(!S.data.events.has(visit.path));
  assert.equal(fs.readFileSync(path.join(dir, 'plan/2026-12-W1.yaml'), 'utf8'), 'sat:\n  - sources/calendar/family/2026-12-04-grandma-and-grandpa-visiting done 10:00\n');
  assert.equal(S.data.events.size, 5);
  // past events leave once a full week has passed after them; ones a plan line points at stay
  assert.equal(keepFrom('2026-12-16'), '2026-12-07');
  assert.equal(keepFrom('2026-12-21'), '2026-12-14');
  assert.deepEqual(await applyCalendar(S, cal, renamed, '2026-12-16'), { added: 0, changed: 0, removed: 0, cleared: 0 });
  assert.deepEqual(await applyCalendar(S, cal, renamed, '2026-12-21'), { added: 0, changed: 0, removed: 0, cleared: 2 });
  assert.equal(log()[0], 'Calendar family: 2 past cleared');
  assert.deepEqual([...S.data.events.keys()].map(p => p.split('/').pop()).sort(),
    ['2026-11-06-ella-piano-lesson', '2026-12-04-grandma-and-grandpa-visiting', '2026-12-15-dentist']);
});

test('calendar: no limit ahead', () => {
  const far = rawFromIcs(['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:far@x', 'SUMMARY:Wedding', 'DTSTART;VALUE=DATE:20280909', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'), 'Europe/London');
  assert.deepEqual(eventsFrom(far, cal, space, TODAY).map(e => e.path), ['sources/calendar/family/2028-09-09-wedding']);
});

test('calendar sync: a copied event file loses the calendar id and is left alone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-cal-'));
  fs.writeFileSync(path.join(dir, 'space.yaml'), 'name: Family\ntimezone: Europe/London\nmembers:\n  - email: a@x.y\n    name: Alex\n    role: owner\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: dir });
  const S = await new Space({ id: 'family', path: dir }, { gitAuthor: { name: 't', email: 't@t' } }).load();
  const raws = rawFromIcs(['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:d1@x', 'SUMMARY:Dentist', 'DTSTART:20261208T100000Z', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'), 'Europe/London');
  await applyCalendar(S, cal, raws, TODAY);
  const file = 'sources/calendar/family/2026-12-08-dentist';
  await S.change('copy', null, tx => tx.write(file + '-copy.yaml', fs.readFileSync(path.join(dir, file + '.yaml'), 'utf8')));
  assert.deepEqual(await applyCalendar(S, cal, raws, TODAY), { added: 0, changed: 0, removed: 0, cleared: 0 });
  assert.equal(S.data.events.get(file)!.id, 'family:d1@x');
  assert.equal(S.data.events.get(file + '-copy')!.id, file + '-copy'); // no id of its own any more
  assert.deepEqual(await applyCalendar(S, cal, raws, TODAY), { added: 0, changed: 0, removed: 0, cleared: 0 });
  assert.ok(S.data.events.has(file + '-copy')); // kept
});
