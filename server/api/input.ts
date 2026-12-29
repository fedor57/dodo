// What clients send, checked: text limits, dates, task and project fields (whitelisted), section
// ids, the request a change belongs to. Every check fails with a 400 and a message for the client.
import { fail } from '../errors.ts';
import { localStamp } from '../format.ts';
import { findTask, findProject, type TaskPatch, type ProjectPatch } from '../engine.ts';
import { memberLabel } from './shape.ts';
import { splitSecId } from '../../shared/ids.ts';
import { parseAt, parseCadence, parseAim, parseEffort, parseDays, ROTATE, slotNames, type RhythmFields } from '../../shared/rhythm.ts';
import { COLORS, parseSize } from '../../shared/model.ts';
import { REMIND_AT_RE } from '../kinds/task.ts';
import type * as ApiT from '../../shared/types.ts';
import type { Space } from '../store.ts';
import type { Actor, Body, People, User } from '../types.ts';

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const DUE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;

/** The due date of an occurrence, "YYYY-MM-DD" with "THH:MM" (or a space) when it has a time; null: not given. */
export function dueOf(v: unknown, field: string): string | null {
  if (v == null || v === '') return null;
  const s = String(v).trim().replace(' ', 'T');
  return DUE_RE.test(s) ? s : fail(400, `${field} must be YYYY-MM-DD or YYYY-MM-DD HH:MM`);
}
/** When an earlier occurrence was done: a stamp that is not in the future, or true for now. */
export function pastOf(v: unknown, data: Space['data']): string | true | null {
  if (v == null || v === false) return null;
  if (v === true) return true;
  const s = dueOf(v, 'past')!.replace('T', ' ');
  return s > localStamp(data.space.timezone) ? fail(400, 'past: not in the future') : s;
}

export const limit = (s: string, n: number, what: string): string => (s.length > n ? fail(400, `${what} is too long (max ${n} characters)`) : s);
/** One line of text (whitespace runs become one space), not empty, at most n characters. */
export const oneLine = (x: unknown, field: string, n: number, missing = `${field} is empty`): string =>
  limit(String(x).replace(/\s+/g, ' ').trim() || fail(400, missing), n, field);
/** Text that must be there ("<field> is required"), trimmed, at most n characters (too long: "<what> is too long"). */
export const requiredText = (x: unknown, field: string, n: number, what = field): string =>
  limit(String(x || '').trim() || fail(400, `${field} is required`), n, what);
/** The text of a comment on a task. */
export const commentText = (x: unknown): string => requiredText(x, 'text', 20000, 'comment');

/** A section id, split (400 when it is not one). */
export const parseSecId = (id: unknown): { project: string; name: string } => splitSecId(String(id)) || fail(400, 'bad sectionId');

// Who a commit is for, the agent that made it, and the request (issue number) it belongs to.
export const requestNo = (body: Body | null | undefined): number | null => {
  const n = body?.request;
  if (n == null || n === '') return null;
  return /^#?\d+$/.test(String(n)) ? Number(String(n).replace('#', '')) : fail(400, 'request must be an issue number');
};
export const actor = (user: User, body: Body): Actor => ({ email: user.email, name: user.name, client: user.client, request: requestNo(body) });
/** A title in a commit message: one line, at most 60 characters. */
export const short = (s: unknown): string => String(s || '').replace(/\s+/g, ' ').slice(0, 60);

// Client fields -> engine patch (whitelisted and checked).
/** A `who` from a request: 'all', a member's email, a list of them, or null / [] for not decided.
 * Kept as the files write it (member names). */
export function whoField(s: Space, v: unknown): People | null {
  const list: unknown[] = Array.isArray(v) ? v : v ? [v] : [];
  const isMember = (e: unknown): boolean => s.data.space.members.some(m => m.email?.toLowerCase() === String(e).toLowerCase());
  return list.some(e => String(e).toLowerCase() === 'all') ? 'all'
    : list.length ? [...new Set(list.map(e => (isMember(e) ? memberLabel(s, e)! : fail(400, `who: ${e} is not a member`))))] : null;
}

export function taskFields(body: Body, data: Space['data'], s: Space): TaskPatch {
  const t: TaskPatch = {};
  const has = (k: string): boolean => Object.prototype.hasOwnProperty.call(body, k);
  if (has('title')) t.title = oneLine(body.title, 'title', 500);
  if (has('description')) t.description = limit(String(body.description ?? ''), 100000, 'description');
  if (has('projectId')) t.project = findProject(data, String(body.projectId)).path;
  if (has('sectionId')) {
    if (body.sectionId == null) t.section = null;
    else {
      const x = parseSecId(body.sectionId);
      if (!has('projectId')) t.project = x.project;
      if (x.project !== t.project) fail(400, 'section belongs to another project');
      t.section = x.name;
    }
  }
  if (has('parentId')) t.parent = body.parentId == null ? null : findTask(data, String(body.parentId)).path;
  if (has('priority')) t.priority = [1, 2, 3, 4].includes(Number(body.priority)) ? (Number(body.priority) as ApiT.Priority) : fail(400, 'priority must be 1-4');
  if (has('size')) {
    const v = body.size == null ? '' : oneLine(body.size, 'size', 20, '');
    t.size = !v ? null : parseSize(v) ?? fail(400, 'size must be S, M or L');
  }
  if (has('due')) {
    const d = body.due as { date?: unknown; string?: unknown; recurring?: unknown } | null | undefined;
    if (d == null) Object.assign(t, { due: null, repeat: null });
    else if (DUE_RE.test(String(d.date || ''))) Object.assign(t, { due: d.date, repeat: d.recurring && d.string ? limit(String(d.string), 200, 'repeat') : null });
    else fail(400, 'bad due');
  }
  if (has('until')) t.until = body.until == null || DATE_RE.test(String(body.until)) ? (body.until as string | null | undefined) ?? null : fail(400, 'bad until');
  if (has('deadline')) t.deadline = body.deadline == null || DATE_RE.test(String(body.deadline)) ? (body.deadline as string | null | undefined) ?? null : fail(400, 'bad deadline');
  if (has('who')) t.who = whoField(s, body.who);
  if (has('remind')) { // members by email or name; one by one (there is no "everyone")
    const list: unknown[] = Array.isArray(body.remind) ? body.remind : body.remind ? [body.remind] : [];
    t.remind = [...new Set(list.map(e => {
      const m = s.data.space.members.find(m => m.email?.toLowerCase() === String(e).toLowerCase() || m.name.toLowerCase() === String(e).toLowerCase());
      return m ? memberLabel(s, m.email)! : fail(400, `remind: ${e} is not a member`);
    }))];
  }
  if (has('remindAt')) {
    const v = body.remindAt == null ? '' : String(body.remindAt).trim().replace('T', ' ');
    t.remindAt = !v ? null : REMIND_AT_RE.test(v) ? v : fail(400, 'remindAt must be HH:MM or YYYY-MM-DD HH:MM');
  }
  // The rhythm fields: text as the file writes it; a value dodo cannot read is refused here.
  const rhythm: [keyof TaskPatch & keyof RhythmFields, (v: string) => unknown, string][] = [
    ['at', parseAt, 'a date and time or "every <day> HH:MM"'], ['cadence', parseCadence, 'an interval like "weekly" or "4 days"'],
    ['aim', parseAim, 'a weekly target like "5x/week" or "3h/week"'], ['effort', parseEffort, 'a duration like "30m" or "1h30m"'],
    ['rotate', v => ROTATE.some(r => r === v), ROTATE.join(', ')],
  ];
  for (const [k, ok, what] of rhythm) {
    if (!has(k)) continue;
    const v = body[k] == null ? '' : oneLine(body[k], k, 200, '');
    (t as Record<string, unknown>)[k] = !v ? null : ok(v) ? v : fail(400, `${k} must be ${what}`);
  }
  if (has('name')) t.name = body.name == null ? null : oneLine(body.name, 'name', 30, '') || null;
  if (has('slot')) {
    const v = body.slot == null ? '' : oneLine(body.slot, 'slot', 50, '');
    const slots = slotNames(s.data.space.slots, s.data.space.slots_weekend);
    t.slot = !v ? null : slots.includes(v) ? v : fail(400, `slot must be one of: ${slots.join(', ')}`);
  }
  if (has('days')) {
    const list = Array.isArray(body.days) ? body.days.map(String) : body.days ? [String(body.days)] : [];
    t.days = !list.length ? [] : parseDays(list) ? list : fail(400, 'days must be weekdays (mon, tue, ...) or weekdays / weekends / daily');
  }
  if (has('source')) {
    const x = body.source as string | { url?: unknown; type?: unknown } | null | undefined;
    t.source = !x ? null : limit(typeof x === 'string' ? x : String(x.url || x.type || ''), 2000, 'source') || null;
  }
  return t;
}

export function projectFields(body: Body, data: Space['data']): ProjectPatch {
  const p: ProjectPatch = {};
  if ('name' in body) p.title = oneLine(body.name, 'name', 200);
  if ('color' in body) p.color = typeof body.color === 'string' && Object.hasOwn(COLORS, body.color) ? body.color : fail(400, 'unknown color');
  if ('parentId' in body) p.parent = body.parentId == null ? null : findProject(data, String(body.parentId)).path;
  for (const k of ['favorite', 'collapsed'] as const) if (k in body) p[k] = !!body[k];
  if ('description' in body) p.description = limit(String(body.description || ''), 100000, 'description');
  return p;
}
