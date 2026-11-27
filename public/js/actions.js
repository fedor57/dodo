// Task / project operations with optimistic updates.
import { S, api, mutate, tkey, esc, icon, childrenOf, inboxOf } from './core.js';
import { toast, confirmDialog, datePicker, projectPicker, menu } from './pickers.js';
import { nextDueDate } from '../lib/dates.js';

const url = t => `/api/tasks/${encodeURIComponent(t.space)}/${encodeURIComponent(t.id)}`;
const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

export async function completeTask(t, row) {
  if (row) { row.classList.add('done'); await new Promise(r => setTimeout(r, 250)); row.classList.add('leaving'); await new Promise(r => setTimeout(r, 250)); }
  const recurring = t.due?.recurring && nextDueDate(t.due);
  const res = await mutate(() => {
    const x = S.tasks.find(y => tkey(y) === tkey(t));
    if (recurring) x.due = { ...x.due, date: recurring };
    else for (const y of [x, ...descendantsOf(x)]) Object.assign(y, { done: nowIso() });
  }, () => api('POST', url(t) + '/complete'));
  toast(recurring ? `Moved to the next date` : '1 task completed', {
    action: 'Undo',
    onAction: () => mutate(null, () => api('POST', url(t) + '/reopen', { previousDate: res.previousDate })),
  });
}

function descendantsOf(t) {
  const out = [];
  const walk = x => childrenOf(x).forEach(c => { out.push(c); walk(c); });
  walk(t);
  return out;
}

export async function reopenTask(t) {
  await mutate(() => { Object.assign(S.tasks.find(y => tkey(y) === tkey(t)), { done: null }); }, () => api('POST', url(t) + '/reopen', {}));
}

export function updateTask(t, patch) {
  return mutate(() => { Object.assign(S.tasks.find(y => tkey(y) === tkey(t)) || {}, patch); }, () => api('PATCH', url(t), patch));
}

export async function addTask(fields) {
  const { space, ...rest } = fields;
  const temp = { id: 'tmp' + Math.random().toString(36).slice(2), space, done: null, comments: [], priority: 4, description: '', parentId: null, sectionId: null, due: null, deadline: null, ...rest };
  if (!temp.projectId) temp.projectId = inboxOf(space)?.id;
  return mutate(() => { S.tasks.push(temp); }, () => api('POST', '/api/tasks', fields));
}

export async function deleteTask(t) {
  const n = descendantsOf(t).length;
  const ok = await confirmDialog('Delete task?', `<b>${esc(t.title)}</b>${n ? ` and its ${n} sub-task${n > 1 ? 's' : ''}` : ''} will be permanently deleted.`);
  if (!ok) return false;
  const ids = new Set([t, ...descendantsOf(t)].map(tkey));
  await mutate(() => { S.tasks = S.tasks.filter(x => !ids.has(tkey(x))); }, () => api('DELETE', url(t)));
  toast('Task deleted');
  return true;
}

export async function moveTask(t, { space, projectId, sectionId }) {
  if (space !== t.space) {
    return mutate(null, () => api('POST', url(t) + '/move', { space, projectId }));
  }
  return updateTask(t, { projectId, sectionId: sectionId || null, ...(t.parentId && projectId !== t.projectId ? { parentId: null } : {}) });
}

export async function duplicateTask(t) {
  const { id, space, comments, done, created, updated, ...rest } = t;
  await addTask({ space, ...rest, title: t.title });
  toast('Task duplicated');
}

export function scheduleTask(anchor, t) {
  datePicker(anchor, { value: t.due, onPick: due => updateTask(t, { due }) });
}

export function taskMenu(anchor, t, { openDetail } = {}) {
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

export function copyLink(t) {
  const link = `${location.origin}/#/task/${t.space}/${t.id}`;
  navigator.clipboard?.writeText(link).then(() => toast('Link copied'), () => toast(link));
}

