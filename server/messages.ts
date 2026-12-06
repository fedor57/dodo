// Changes to messages (messages/<name>.yaml), inside one change (tx) like engine.ts. A one-off goes
// when it is dismissed; one whose time has passed goes at the next change of messages. A repeating
// one is dismissed for a day by a `done` line in that week's plan (shared/messages.ts).
import { fail } from './errors.ts';
import { slugify } from './format.ts';
import { serializeMessage, MESSAGES } from './kinds/message.ts';
import { applyPlanOps } from './plans.ts';
import { isExpired, isRepeating, parseShow } from '../shared/messages.ts';
import { weekOf, weekdayOf } from '../shared/rhythm.ts';
import type { Tx } from './store.ts';
import type { BoardMessage } from '../shared/types.ts';
import type { MessageFile, SpaceData } from './types.ts';

export type MessagePatch = Partial<Pick<MessageFile, 'title' | 'who' | 'at' | 'until' | 'alert' | 'by' | 'notes'>>;

/** The shared view of a file (who as the file names people: enough for the time rules). */
export const asMessage = (space: string, m: MessageFile): BoardMessage => ({
  space, id: m.path, title: m.title, who: m.who, at: m.at, until: m.until, alert: m.alert, by: m.by, notes: m.notes, repeating: isRepeating(m),
});

export const findMessage = (data: SpaceData, path: string): MessageFile => data.messages.get(path) ?? fail(404, 'No such message');

function check(m: MessageFile): void {
  if (!m.title.trim()) fail(400, 'title is empty');
  if (m.at && !parseShow(m.at)) fail(400, `at: "${m.at}" is not a date or a recurrence with an optional time window ("2026-12-04 18:05", "every sat 07:00-10:00")`);
  if (m.until && !/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(m.until)) fail(400, 'until must be YYYY-MM-DD or YYYY-MM-DD HH:MM');
}

/** Remove one-offs whose time has passed (but not `keep`). */
async function prune(tx: Tx, data: SpaceData, now: string, keep: string | null = null): Promise<void> {
  for (const m of data.messages.values()) if (m.path !== keep && isExpired(asMessage('', m), now)) await tx.remove(m.path + '.yaml');
}

export async function createMessage(tx: Tx, data: SpaceData, f: MessagePatch & { title: string }, now: string): Promise<string> {
  const m: MessageFile = { path: '', title: f.title, who: f.who ?? null, at: f.at ?? null, until: f.until ?? null, alert: f.alert ?? null, by: f.by ?? null, notes: f.notes ?? null, extra: {} };
  check(m);
  m.path = `${MESSAGES}/${await tx.freeSlug(MESSAGES, slugify(f.title, 'message'))}`;
  await prune(tx, data, now);
  await tx.write(m.path + '.yaml', serializeMessage(m));
  return m.path;
}

export async function updateMessage(tx: Tx, data: SpaceData, path: string, patch: MessagePatch, now: string): Promise<string> {
  const old = findMessage(data, path);
  const m: MessageFile = { ...old, ...patch };
  check(m);
  let to = path;
  if (slugify(m.title, 'message') !== slugify(old.title, 'message')) {
    to = `${MESSAGES}/${await tx.freeSlug(MESSAGES, slugify(m.title, 'message'), path.slice(MESSAGES.length + 1))}`;
    await tx.move(path, to); // and its plan lines
  }
  m.path = to;
  await prune(tx, data, now, path);
  await tx.write(to + '.yaml', serializeMessage(m));
  return to;
}

export async function deleteMessage(tx: Tx, data: SpaceData, path: string): Promise<void> {
  findMessage(data, path);
  await tx.remove(path + '.yaml');
}

/** No longer relevant: a one-off is removed; a repeating one is dismissed for `date`. */
export async function dismissMessage(tx: Tx, data: SpaceData, path: string, date: string, now: string): Promise<void> {
  const m = findMessage(data, path);
  if (isRepeating(m)) return applyPlanOps(tx, data, weekOf(date), [{ op: 'done', list: weekdayOf(date), what: path }], now);
  await tx.remove(path + '.yaml');
  await prune(tx, data, now);
}
