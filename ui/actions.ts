// Task / project operations with optimistic updates.
import { S, tkey, childrenOf, inboxOf } from './core.ts';
import { api, mutate } from './api.ts';
import { esc } from './markup.ts';
import { icon } from './icons.ts';
import { toast, confirmDialog, datePicker, projectPicker, menu } from './pickers.ts';
import { itemHref } from './address.ts';
import { nextDueDate, ymd } from '../shared/dates.ts';
import type { Task, TaskFields, TaskResult, Due, DueDate } from '../shared/types.ts';

/** A new task as sent to POST /api/tasks. */
export type NewTask = TaskFields & { space: string; goal?: string };

const url = (t: { space: string; id: string }) => `/api/tasks/${encodeURIComponent(t.space)}/${encodeURIComponent(t.id)}`;
const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Complete a task. `instance`: the due date the caller showed (default: the current one). A
 * repeating task already moved on from it is not moved again: that instance is done. */
export async function completeTask(t: Task, row?: HTMLElement | null, instance: DueDate | null = t.due?.date ?? null): Promise<void> {
  if (t.due?.recurring && instance && t.due.date !== instance) return;
  if (row) { row.classList.add('done'); await new Promise(r => setTimeout(r, 250)); row.classList.add('leaving'); await new Promise(r => setTimeout(r, 250)); }
  const recurring = t.due?.recurring && nextDueDate(t.due);
  const res = await mutate(() => {
    const x = S.tasks.find(y => tkey(y) === tkey(t));
    if (!x) throw new Error('task not found');
    if (recurring) { addTick(x, x.due!.date); x.due = { ...(x.due as Due), date: recurring }; } // recurring: it has a due date
    else for (const y of [x, ...descendantsOf(x)]) Object.assign(y, { done: nowIso() });
  }, () => api<Task & { previousDate?: DueDate }>('POST', url(t) + '/complete', instance ? { due: instance } : {}));
  if (recurring && !res.previousDate) return; // done meanwhile (another tap, another device)
  toast(recurring ? `Moved to the next date` : '1 task completed', {
    action: 'Undo',
    onAction: () => mutate(null, () => api('POST', url(t) + '/reopen', { previousDate: res.previousDate })),
  });
}

function descendantsOf(t: Task): Task[] {
  const out: Task[] = [];
  const walk = (x: Task) => childrenOf(x).forEach(c => { out.push(c); walk(c); });
  walk(t);
  return out;
}

// Ticks as the server will have them, until it answers (the time shown is this device's).
function addTick(x: Task, due: DueDate, at = `${ymd(new Date())} ${new Date().toTimeString().slice(0, 5)}`): void {
  x.ticks = { count: (x.ticks?.count ?? 0) + 1, last: [{ due, at }, ...x.ticks?.last ?? []].sort((a, b) => b.due.localeCompare(a.due)).slice(0, 10) };
}

/** Record an occurrence a repeating task has moved on from; at: when it was done (none: now). The dates stay,
 * unless it is the current one: then this completes it. */
export async function tickAgain(t: Task, due: DueDate, at?: string): Promise<void> {
  await mutate(() => { const x = S.tasks.find(y => tkey(y) === tkey(t)); if (x) addTick(x, due, at); }, () => api('POST', url(t) + '/complete', { due, past: at ?? true }));
}

/** Reopen a task; `previousDate`: a repeating task's occurrence was not done. Its dates go back there when it
 * was the latest one. */
export async function reopenTask(t: Task, previousDate?: DueDate): Promise<void> {
  await mutate(() => {
    const x = S.tasks.find(y => tkey(y) === tkey(t));
    if (!x) throw new Error('task not found');
    if (!previousDate || !x.ticks) { Object.assign(x, { done: null }); return; }
    const { count, last } = x.ticks, latest = last[0]?.due === previousDate;
    x.ticks = { count: count - 1, last: last.filter(y => y.due !== previousDate) };
    if (latest && x.due) Object.assign(x, { done: null, due: { ...x.due, date: previousDate } });
  }, () => api('POST', url(t) + '/reopen', previousDate ? { previousDate } : {}));
}

export function updateTask(t: Task, patch: TaskFields): Promise<TaskResult> {
  return mutate(() => { Object.assign(S.tasks.find(y => tkey(y) === tkey(t)) || {}, patch); }, () => api<TaskResult>('PATCH', url(t), patch));
}

export async function addTask(fields: NewTask, { silent = false }: { silent?: boolean } = {}): Promise<Task> {
  const { space, ...rest } = fields;
  // A stand-in until the server answers: not a full Task (no assignee, source, ...; fields as sent).
  const temp = { id: 'tmp' + Math.random().toString(36).slice(2), space, done: null, comments: [], priority: 4, description: '', parentId: null, sectionId: null, due: null, deadline: null, ...rest };
  if (!temp.projectId) temp.projectId = inboxOf(space)?.id;
  return mutate(() => { S.tasks.push(temp as unknown as Task); }, () => api<Task>('POST', '/api/tasks', fields), { silent });
}

export async function deleteTask(t: Task): Promise<boolean> {
  const n = descendantsOf(t).length;
  const ok = await confirmDialog('Delete task?', `<b>${esc(t.title)}</b>${n ? ` and its ${n} sub-task${n > 1 ? 's' : ''}` : ''} will be permanently deleted.`);
  if (!ok) return false;
  const ids = new Set([t, ...descendantsOf(t)].map(tkey));
  await mutate(() => { S.tasks = S.tasks.filter(x => !ids.has(tkey(x))); }, () => api('DELETE', url(t)));
  toast('Task deleted');
  return true;
}

export async function moveTask(t: Task, { space, projectId, sectionId }: { space: string; projectId?: string; sectionId?: string | null }): Promise<TaskResult> {
  if (space !== t.space) {
    return mutate(null, () => api<TaskResult>('POST', url(t) + '/move', { space, projectId }));
  }
  return updateTask(t, { projectId, sectionId: sectionId || null, ...(t.parentId && projectId !== t.projectId ? { parentId: null } : {}) });
}

export async function duplicateTask(t: Task): Promise<void> {
  const { id, space, comments, done, created, updated, ticks, ...rest } = t;
  await addTask({ space, ...rest, title: t.title });
  toast('Task duplicated');
}

export function scheduleTask(anchor: Element, t: Task): void {
  datePicker(anchor, { value: t.due, onPick: due => updateTask(t, { due }) });
}

export function taskMenu(anchor: Element, t: Task, { openDetail }: { openDetail?: (t: Task) => void } = {}): void {
  menu(anchor, [
    ...(openDetail ? [{ label: 'Open', icon: icon.edit(16), onClick: () => openDetail(t) }] : []),
    { label: 'Schedule…', icon: icon.calendar(16), onClick: () => scheduleTask(anchor, t) },
    { label: 'Move to…', icon: icon.arrowRight(16), onClick: () => projectPicker(anchor, { current: t, onPick: dest => moveTask(t, dest) }) },
    { label: 'Duplicate', icon: icon.copy(16), onClick: () => duplicateTask(t) },
    { label: 'Copy link', icon: icon.link(16), onClick: () => copyLink(t) },
    '-',
    { label: 'Delete', icon: icon.trash(16), danger: true, onClick: () => deleteTask(t) },
  ]);
}

export function copyLink(t: Task): void {
  copyAddress(itemHref('task', t.space, t.id));
}

/** Copy the link to a page or an open item. */
export function copyAddress(hash = location.hash): void {
  const link = `${location.origin}/${hash}`;
  navigator.clipboard?.writeText(link).then(() => toast('Link copied'), () => toast(link));
}

