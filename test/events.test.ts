import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Events } from '../server/events.ts';

test('events: every listener runs, a failing one only reaches the log', t => {
  const errors = t.mock.method(console, 'error', () => {});
  const ev = new Events();
  const seen: string[] = [];
  ev.on('boardTouch', () => { throw new Error('device away'); });
  ev.on('boardTouch', ({ board }) => { seen.push(board); });
  assert.doesNotThrow(() => ev.emit('boardTouch', { board: 'kitchen' }));
  assert.deepEqual(seen, ['kitchen']);
  assert.equal(errors.mock.callCount(), 1);
});

test('events: nobody listening is fine', () => {
  assert.doesNotThrow(() => new Events().emit('boardTouch', { board: 'kitchen' }));
});
