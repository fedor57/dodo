import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initSpace } from '../scripts/init-space.ts';
import { validateSpace } from '../scripts/validate.ts';
import { PROJECT_KEYS } from '../server/format.ts';
import { TASK_KEYS } from '../server/kinds/task.ts';

test('the schemas list every key the app writes', () => {
  const keys = (name: string) => Object.keys((JSON.parse(fs.readFileSync(new URL(`../schemas/${name}.schema.json`, import.meta.url), 'utf8')) as { properties: object }).properties).sort();
  assert.deepEqual(keys('task'), TASK_KEYS.toSorted());
  assert.deepEqual(keys('project'), PROJECT_KEYS.toSorted());
});

test('validator: reminder fields', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-validate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  initSpace(dir, { name: 'Home', owner: 'alex@example.com', ownerName: 'Alex' });
  fs.mkdirSync(path.join(dir, 'inbox'), { recursive: true });
  const problems = (yaml: string) => {
    fs.writeFileSync(path.join(dir, 'inbox/call.yaml'), `title: Call\n${yaml}`);
    return validateSpace(dir).filter(x => x.text.startsWith('inbox/call')).map(x => x.text.replace('inbox/call.yaml', '').slice(1));
  };
  assert.deepEqual(problems('due: 2027-01-05\nremind: Alex\nremind_at: 11:30\ngoogle:\n  Alex: abc123\n'), []);
  assert.deepEqual(problems('remind: [alex@example.com]\nremind_at: 2027-01-05 9:30\n'), []);
  assert.deepEqual(problems('remind: [Alex, Sam]\n'), [' remind: Sam is not a member']);
  assert.deepEqual(problems('remind: All\n'), [' remind: All is ignored, name the members one by one']);
  assert.match(problems('remind_at: soon\n').join('\n'), /remind_at: does not match/);
  assert.match(problems('google:\n  Alex: 5\n').join('\n'), /google\.Alex: expected string/);
});

test('validator: links to messages and events are known, others are reported', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-validate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  initSpace(dir, { name: 'Home', owner: 'alex@example.com', ownerName: 'Alex' });
  const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
  write('messages/bring-the-pass.yaml', 'title: Bring the pass\n');
  write('sources/calendar/family/2027-01-05-concert.yaml', 'title: Concert\nstart: 2027-01-05\n');
  write('inbox/call.yaml', 'title: Call\nnotes: "[[messages/bring-the-pass]] [[sources/calendar/family/2027-01-05-concert]] [[messages/gone]]"\n');
  assert.deepEqual(validateSpace(dir).filter(x => x.text.includes('link')).map(x => x.text), ['inbox/call.yaml: broken link [[messages/gone]]']);
});
