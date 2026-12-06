// Messages for the board (messages/<name>.yaml): post, change, remove, and dismiss (no longer
// relevant: a one-off goes, a repeating one is done for the day).
import { fail } from '../../errors.ts';
import { access } from '../../identity.ts';
import { nowStamp } from '../../plans.ts';
import { createMessage, updateMessage, deleteMessage, dismissMessage, findMessage, type MessagePatch } from '../../messages.ts';
import { actor, oneLine, short, whoField } from '../input.ts';
import { apiMessage, messagesOut } from '../shape.ts';
import { alertText, defaultUntil, parseAlert } from '../../../shared/messages.ts';
import { isMemberNamed } from '../../../shared/model.ts';
import type { Space } from '../../store.ts';
import type { App, Body, MessageFile, User } from '../../types.ts';
import type { Router } from '../router.ts';

const STAMP_RE = /^\d{4}-\d{2}-\d{2}( \d{1,2}:\d{2})?$/;
const has = (b: Body, k: string): boolean => Object.prototype.hasOwnProperty.call(b, k);

/** The fields a request sets; who may name members by email or name. */
function fields(s: Space, body: Body): MessagePatch {
  const f: MessagePatch = {};
  if (has(body, 'title')) f.title = oneLine(body.title, 'title', 200);
  if (has(body, 'who')) {
    const list: unknown[] = Array.isArray(body.who) ? body.who : body.who ? [body.who] : [];
    f.who = whoField(s, list.map(w => s.data.space.members.find(m => isMemberNamed(m, String(w)))?.email ?? w));
  }
  if (has(body, 'at')) f.at = body.at == null || body.at === '' ? null : oneLine(body.at, 'at', 80);
  if (has(body, 'until')) {
    const u = body.until == null || body.until === '' ? null : String(body.until).trim();
    f.until = u === null ? null : STAMP_RE.test(u) ? u.replace(/ (\d):/, ' 0$1:') : fail(400, 'until must be YYYY-MM-DD or YYYY-MM-DD HH:MM');
  }
  if (has(body, 'alert')) {
    const a = body.alert == null || body.alert === '' ? null : parseAlert(body.alert) ?? fail(400, 'alert must be "HH:MM" with a duration: "07:45 30m"');
    f.alert = a && alertText(a);
  }
  if (has(body, 'notes')) f.notes = body.notes == null ? null : String(body.notes).replace(/\s+$/, '') || null;
  return f;
}

/** Who may post: anyone in the Space, viewers too (a note on the family board is not an edit of
 * the Space's tasks). A viewer changes and removes only the messages they posted. */
const forPosting = (user: User, space: unknown): Space => access(user, space);
function forChanging(user: User, space: unknown, id: unknown): { s: Space; m: MessageFile } {
  const s = access(user, space);
  const m = findMessage(s.data, String(id || ''));
  const viewer = user.visible.find(v => v.s === s)?.role === 'viewer';
  if (viewer && m.by !== user.name) fail(403, 'Only the one who posted it can change this message');
  return { s, m };
}

export function messageRoutes({ route }: Router, _app: App): void {
  route('GET', '/api/messages/:space', ({ user, params }) => messagesOut(access(user, params.space)));

  route('POST', '/api/messages/:space', async ({ user, params, body }) => {
    const s = forPosting(user, params.space);
    const f = fields(s, body);
    if (!f.title) fail(400, 'title is empty');
    const now = nowStamp(s.data);
    if (!f.at && !has(body, 'until')) f.until = defaultUntil(now.slice(0, 10)); // posted now: for 3 days
    f.at ??= now;
    f.by = user.name;
    let path = '';
    await s.change(`Message: ${short(f.title)}`, actor(user, body), async (tx, data) => { path = await createMessage(tx, data, { ...f, title: f.title! }, now); });
    return apiMessage(s, findMessage(s.data, path));
  });

  route('PATCH', '/api/messages/:space', async ({ user, params, body }) => {
    const { s, m: old } = forChanging(user, params.space, body.id);
    const f = fields(s, body);
    let path = old.path;
    await s.change(`Message: ${short(f.title ?? old.title)}`, actor(user, body), async (tx, data) => { path = await updateMessage(tx, data, old.path, f, nowStamp(data)); });
    return apiMessage(s, findMessage(s.data, path));
  });

  route('DELETE', '/api/messages/:space', async ({ user, params, body }) => {
    const { s, m } = forChanging(user, params.space, body.id);
    await s.change(`Remove message: ${short(m.title)}`, actor(user, body), (tx, data) => deleteMessage(tx, data, m.path));
    return { deleted: m.path };
  });

  route('POST', '/api/messages/:space/dismiss', async ({ user, params, body }) => {
    const { s, m } = forChanging(user, params.space, body.id);
    const now = nowStamp(s.data);
    const date = body.date ? (/^\d{4}-\d{2}-\d{2}$/.test(String(body.date)) ? String(body.date) : fail(400, 'date must be YYYY-MM-DD')) : now.slice(0, 10);
    await s.change(`Dismiss message: ${short(m.title)}`, actor(user, body), (tx, data) => dismissMessage(tx, data, m.path, date, now));
    return { ok: true as const };
  });
}
