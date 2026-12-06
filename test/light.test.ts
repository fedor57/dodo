import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addresses } from '../server/light.ts';

const device = 'adb-ABCD1234-xYz9Qw._adb-tls-connect._tcp';
const head = 'List of discovered mdns services\n';

test('light: wireless debugging on, the address it has now', () => {
  const listing = head + 'adb-ABCD1234\t_adb._tcp\t10.0.0.5:5555\nadb-ABCD1234-xYz9Qw\t_adb-tls-connect._tcp\t10.0.0.5:41234\n';
  assert.deepEqual(addresses(listing, device), { tls: '10.0.0.5:41234', tcp: '10.0.0.5:5555' });
});

test('light: wireless debugging off, plain ADB on 5555 still announced', () => {
  assert.deepEqual(addresses(head + 'adb-ABCD1234\t_adb._tcp\t10.0.0.5:5555\n', device), { tls: undefined, tcp: '10.0.0.5:5555' });
});

test('light: another device or nothing announced', () => {
  const other = head + 'adb-OTHER999-aaaa\t_adb-tls-connect._tcp\t10.0.0.9:40000\nadb-OTHER999\t_adb._tcp\t10.0.0.9:5555\n';
  assert.deepEqual(addresses(other, device), { tls: undefined, tcp: undefined });
  assert.deepEqual(addresses('', device), { tls: undefined, tcp: undefined });
});
