// The personal board's lanes (shared/today.ts): parts of the day, what is next, what is left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PARTS, layoutToday, partOf, partsOf } from '../shared/today.ts';
import type { DayEntry, DaySpace } from '../shared/day.ts';

const D = '2026-12-10'; // a Thursday
const sp: DaySpace = { id: 's', timezone: 'UTC', members: [], slots: { morning: '07:00-08:15', 'after-school': '15:30-18:00', evening: '18:00-21:00' }, slotsWeekend: {}, tasks: [], plans: [], events: [] };
const plain: DaySpace = { ...sp, id: 'p', slots: {} };
const e = (title: string, f: Partial<DayEntry> = {}): DayEntry => ({
  key: title, space: 'p', date: D, band: 'todo', title, name: null, task: null, line: null, event: null, until: null, continued: false,
  mark: { kind: 'line', space: 'p', period: '2026-12-W2', list: 'thu' }, time: null, slot: null, who: null, effort: null, important: false,
  done: false, pressure: 'none', from: null, deadline: null, aim: null, lastDone: null, stale: false, note: null, ...f,
});
const titles = (l: DayEntry[]) => l.map(x => x.title);

test('parts: the default ones, or from slots (first from midnight, each to the next start)', () => {
  assert.equal(partsOf(undefined, D), DEFAULT_PARTS);
  assert.deepEqual(partsOf(sp, D).map(p => `${p.label} ${p.start}-${p.end}`), ['Morning 00:00-15:30', 'After school 15:30-18:00', 'Evening 18:00-24:00']);
});

test('an entry goes to a part by time, or by its slot in its own Space', () => {
  assert.equal(partOf(e('a', { time: '13:00' }), DEFAULT_PARTS, [plain])?.name, 'day');
  assert.equal(partOf(e('b', { space: 's', slot: 'after-school' }), DEFAULT_PARTS, [sp])?.name, 'day');
  assert.equal(partOf(e('c', { slot: 'evening' }), DEFAULT_PARTS, [plain])?.name, 'evening'); // by name
  assert.equal(partOf(e('d'), DEFAULT_PARTS, [plain]), null);
});

test('the lanes at 14:50: next, must-dos, planned now, what is left, the parts and anytime', () => {
  const all = [
    e('swim', { time: '09:00', done: true, band: 'schedule' }),
    e('call', { time: '10:00' }), // a timed task not done: missed
    e('reading', { slot: 'morning' }), // a part that is over
    e('piano', { time: '15:30', band: 'schedule' }),
    e('dinner', { time: '18:00', band: 'schedule' }),
    e('practice', { slot: 'evening', effort: 30 }),
    e('photos', { slot: 'day' }),
    e('rent', { deadline: D, pressure: 'deadline' }),
    e('sink'),
  ];
  const L = layoutToday(all, '14:50', DEFAULT_PARTS, [plain]);
  assert.deepEqual(L.next.map(n => `${n.entry.title}:${n.inMinutes}`), ['piano:40']); // dinner is in a later part
  assert.deepEqual(titles(L.must), ['rent']);
  assert.equal(L.current?.name, 'day');
  assert.deepEqual(titles(L.planned), ['photos']);
  assert.deepEqual(titles(L.left), ['call', 'reading']);
  assert.deepEqual(L.parts.map(p => `${p.part.name}:${p.state}:${titles(p.entries).join(',')}`), ['morning:past:swim', 'day:now:', 'evening:later:dinner,practice']);
  assert.deepEqual(titles(L.anytime), ['sink']);
  assert.deepEqual(titles(L.stillToday), []);
});

test('in the last part of the day, the anytime to-dos not done join Now', () => {
  const L = layoutToday([e('sink'), e('swept', { done: true })], '19:00', DEFAULT_PARTS, [plain]);
  assert.deepEqual(titles(L.stillToday), ['sink']);
  assert.deepEqual(titles(L.anytime), ['swept']);
});

test('in the evening, its efforts and everything timed still to come move to Now', () => {
  const L = layoutToday([e('practice', { slot: 'evening' }), e('later', { time: '21:00', band: 'schedule' }), e('last', { time: '22:00', band: 'schedule' })], '19:00', DEFAULT_PARTS, [plain]);
  assert.deepEqual(titles(L.planned), ['practice']);
  assert.deepEqual(L.next.map(n => n.entry.title), ['later', 'last']);
  assert.deepEqual(L.parts.map(p => p.part.name), ['evening']);
});

test('nothing timed left in this part: Now shows the next one from a later part', () => {
  const L = layoutToday([e('dinner', { time: '18:00', band: 'schedule' }), e('film', { time: '20:00', band: 'schedule' })], '14:00', DEFAULT_PARTS, [plain]);
  assert.deepEqual(L.next.map(n => `${n.entry.title}:${n.inMinutes}`), ['dinner:240']);
});

test('what starts more than 4 h from now is not in Now, even in this part of the day', () => {
  const L = layoutToday([e('standup', { time: '11:00', band: 'schedule' }), e('meeting', { time: '15:45', band: 'schedule' })], '00:30', DEFAULT_PARTS, [plain]);
  assert.deepEqual(L.next, []);
  assert.deepEqual(L.parts.map(p => `${p.part.name}:${titles(p.entries).join(',')}`), ['morning:standup', 'day:meeting']);
});

test('an event on now is next, with 0 minutes', () => {
  const ev = { path: 'x', calendar: 'c', title: 'Meeting', name: null, who: null, start: `${D} 14:00`, end: `${D} 15:00`, repeat: null, except: [], location: null, url: null };
  const L = layoutToday([e('meeting', { time: '14:00', band: 'schedule', event: ev, until: `${D} 15:00` })], '14:30', DEFAULT_PARTS, [plain]);
  assert.deepEqual(L.next.map(n => n.inMinutes), [0]);
});

test('a long event on now does not hide what starts after it: each is a card', () => {
  const ev = { path: 'x', calendar: 'c', title: 'Fair', name: null, who: null, start: `${D} 13:00`, end: `${D} 18:00`, repeat: null, except: [], location: null, url: null };
  const all = [
    e('fair', { time: '13:00', band: 'schedule', event: ev, until: `${D} 18:00` }),
    e('palace', { time: '14:00', band: 'schedule', event: { ...ev, title: 'Palace', start: `${D} 14:00`, end: `${D} 16:00` }, until: `${D} 16:00` }),
    e('talk', { time: '19:00', band: 'schedule' }),
  ];
  const L = layoutToday(all, '13:30', DEFAULT_PARTS, [plain]);
  assert.deepEqual(L.next.map(n => `${n.entry.title}:${n.inMinutes}`), ['fair:0', 'palace:30']);
  assert.deepEqual(L.parts.find(p => p.part.name === 'evening')?.entries.map(x => x.title), ['talk']);
});
