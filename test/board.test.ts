// The wall board's rules that do not need a running server: quiet hours, the weather answer, and
// which column an entry of a Space shown on the board goes to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WAKE_MS, dayLabel, dueLabel, isNight, nightState, renderFamily, renderNight, renderWeek, type BoardDay } from '../server/board.ts';
import { readWeather } from '../server/weather.ts';
import { boardWho, type DaySpace } from '../shared/day.ts';
import type { BoardConfig } from '../server/types.ts';
import type { Space } from '../server/store.ts';

const board = (night?: string): BoardConfig => ({ name: 'test', space: 'family', sha256: '0'.repeat(64), ...(night ? { night } : {}) });

test('quiet hours across midnight, and within a day', () => {
  assert.equal(isNight(board(), '2026-12-04 22:00'), true);
  assert.equal(isNight(board(), '2026-12-04 06:29'), true);
  assert.equal(isNight(board(), '2026-12-04 06:30'), false);
  assert.equal(isNight(board(), '2026-12-04 21:59'), false);
  assert.equal(isNight(board('13:00-14:00'), '2026-12-04 13:30'), true);
  assert.equal(isNight(board('13:00-14:00'), '2026-12-04 14:00'), false);
  assert.equal(isNight(board('nonsense'), '2026-12-04 23:00'), false);
  assert.equal(isNight(board('00:00-06:30'), '2026-12-04 23:59'), false);
  assert.equal(isNight(board('00:00-06:30'), '2026-12-05 00:00'), true);
});

test('a tap wakes the board at night for a while; the awake page looks again when it ends', () => {
  const t = 1_000_000;
  assert.deepEqual(nightState(false, 0, t), { asleep: false });
  assert.deepEqual(nightState(true, 0, t), { asleep: true });
  assert.deepEqual(nightState(true, t + WAKE_MS, t), { asleep: false, refresh: 302 });
  assert.deepEqual(nightState(true, t + WAKE_MS, t + WAKE_MS), { asleep: true });
});

test('weather: now, the day range, the first hour of rain', () => {
  const a = {
    current: { temperature_2m: 6.6 },
    daily: { temperature_2m_max: [9.4], temperature_2m_min: [3.2] },
    hourly: { time: ['2026-12-04T09:00', '2026-12-04T10:00', '2026-12-04T11:00', '2026-12-04T14:00'], precipitation: [1, 0, 0, 0.5], precipitation_probability: [90, 10, 20, 70] },
  };
  assert.deepEqual(readWeather(a, '2026-12-04T10:15'), { temp: 7, max: 9, min: 3, sky: null, rainFrom: '14:00', updated: '10:15', days: [] });
  assert.deepEqual(readWeather({ ...a, daily: { time: ['2026-12-04', '2026-12-05'], weather_code: [3, 61], temperature_2m_max: [9.4, 8], temperature_2m_min: [3.2, 2] } }, '2026-12-04T10:15')!.days,
    [{ date: '2026-12-04', sky: '☁️', max: 9, min: 3 }, { date: '2026-12-05', sky: '🌧️', max: 8, min: 2 }]);
  assert.equal(readWeather({ ...a, current: { temperature_2m: 6.6, weather_code: 0, is_day: 0 } }, '2026-12-04T10:15')!.sky, '🌙');
  assert.equal(readWeather({ ...a, current: { temperature_2m: 6.6, weather_code: 63, is_day: 1 } }, '2026-12-04T10:15')!.sky, '🌧️');
  assert.equal(readWeather(a, '2026-12-04T09:40')!.rainFrom, 'now');
  assert.equal(readWeather(a, '2026-12-04T15:00')!.rainFrom, null);
  assert.equal(readWeather({}, '2026-12-04T10:00'), null);
});

test("an undecided entry of a Space on the board goes to that Space's owners", () => {
  const sp = (id: string, members: DaySpace['members']): DaySpace => ({ id, timezone: 'Europe/London', members, slots: {}, slotsWeekend: {}, tasks: [], plans: [], events: [] });
  const spaces = [
    sp('family', [{ email: 'a@x.y', name: 'A', role: 'owner' }, { email: 'k@x.y', name: 'K', role: 'editor' }]),
    sp('kid', [{ email: 'k@x.y', name: 'K', role: 'owner' }, { email: 'a@x.y', name: 'A', role: 'editor' }]),
  ];
  assert.deepEqual(boardWho({ space: 'kid', who: null }, spaces, 'family'), ['k@x.y']);
  assert.equal(boardWho({ space: 'kid', who: 'all' }, spaces, 'family'), 'all');
  assert.deepEqual(boardWho({ space: 'kid', who: ['a@x.y'] }, spaces, 'family'), ['a@x.y']);
  assert.equal(boardWho({ space: 'family', who: null }, spaces, 'family'), null);
});

test('days in a text: a weekday only within a week, deadlines further away in weeks', () => {
  const t = '2026-12-23'; // a Wednesday
  assert.deepEqual(['2026-12-29', '2026-12-30', '2027-01-05', '2026-12-21', '2026-12-14'].map(d => dayLabel(d, t)), ['Tue', '30 Dec', '5 Jan', 'Mon', '14 Dec']);
  assert.deepEqual(['2026-12-29', '2026-12-30', '2027-01-05', '2027-01-12', '2027-03-28'].map(d => dueLabel(d, t)), ['Tue', 'in a week', 'in 2 weeks', 'in 3 weeks', '28 Mar']);
});

test('a column opens its week; anywhere on a week goes back', () => {
  const day = (layout: 'columns' | 'split'): BoardDay => ({
    board: { ...board(), layout }, home: { id: 'family' } as Space, spaces: [], today: '2026-12-04', now: '2026-12-04 10:00',
    columns: [{ email: null, name: 'All' }, { email: 'a@x.y', name: 'A' }, { email: 'k@x.y', name: 'K' }],
    messages: [], alerts: [], names: new Map(),
  });
  for (const layout of ['columns', 'split'] as const) {
    const html = renderFamily(day(layout), null);
    for (const to of ['/board/week', '/board/week?person=a%40x.y', '/board/week?person=k%40x.y']) {
      assert.equal(html.split(`data-go="${to}"`).length - 1, 2, `${layout} ${to}: the name and the cell`);
    }
    assert.match(renderNight(day(layout)), /<a class="night" [^>]*data-go="\/board"/);
    assert.match(renderWeek(day(layout), 'a@x.y'), /<main [^>]*data-go="\/board"/);
  }
});
