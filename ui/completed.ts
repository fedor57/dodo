// "Show completed" at the end of a project: what was done there, from the archive too, loaded only when
// asked (the last 12 months, then a year at a time), and an archived task opened read-only.
import { S, taskByKey, rerender, enc, writable, projectOf } from './core.ts';
import { api, mutate } from './api.ts';
import { esc, md, mdInline, hash } from './markup.ts';
import { icon } from './icons.ts';
import { el, openLayer, toast } from './pickers.ts';
import { setAddress, dropAddress, itemHref } from './address.ts';
import { openDetail } from './detail.ts';
import { MON_LONG, MON_SHORT, addDays, fromYmd, ymd } from '../shared/dates.ts';
import type { CompletedTasks, Task, TaskResult } from '../shared/types.ts';

type DoneRow = CompletedTasks['tasks'][number];
/** One project's list: what is loaded, remembered while the page is open. */
interface Shown { tag: string | undefined; since: string; tasks: DoneRow[]; years: number[]; opened: number[]; loading: boolean; error?: string }
const shown = new Map<string, Shown>();

const get = (space: string, project: string, range = ''): Promise<CompletedTasks> =>
  api<CompletedTasks>('GET', `/api/completed/${enc(space)}?project=${enc(project)}${range}`);

/** Load (again) the last 12 months and every year opened since. */
async function load(space: string, project: string): Promise<void> {
  const key = `${space}/${project}`, x = shown.get(key)!;
  if (x.loading) return;
  x.loading = true;
  const tag = S.stateTag;
  try {
    const recent = await get(space, project);
    const before = ymd(addDays(fromYmd(recent.from), -1)); // a year cut by the 12 months: its earlier part
    const older = await Promise.all(x.opened.map(y => get(space, project, `&from=${y}-01-01&to=${`${y}-12-31` < before ? `${y}-12-31` : before}`)));
    Object.assign(x, { since: recent.from, tasks: [recent, ...older].flatMap(r => r.tasks).sort((a, b) => b.day.localeCompare(a.day)), years: recent.years, error: undefined });
  } catch (e) { x.error = (e as Error).message; }
  x.tag = tag;
  x.loading = false;
  rerender();
}

/** The link's tap: show, hide, or (year) add an earlier year. */
export function showCompleted(space: string, project: string, year: number | null): void {
  const key = `${space}/${project}`, x = shown.get(key);
  if (year !== null && x) { x.opened.push(year); void load(space, project); return; }
  if (x) { shown.delete(key); rerender(); return; }
  shown.set(key, { tag: undefined, since: '', tasks: [], years: [], opened: [], loading: false });
  void load(space, project);
  rerender();
}

export function completedBlock(space: string, project: string): string {
  const x = shown.get(`${space}/${project}`);
  const link = (label: string, year = '') => `<button class="quiet-link" data-action="show-completed" data-space="${esc(space)}" data-id="${esc(project)}"${year ? ` data-year="${year}"` : ''}>${label}</button>`;
  if (!x) return `<div class="completed">${link('Show completed')}</div>`;
  if (x.tag !== S.stateTag && !x.loading) void load(space, project); // something changed: the list follows
  let html = `<div class="completed">${link('Hide completed')}`;
  if (x.error) html += `<div class="empty">${esc(x.error)}</div>`;
  const months = Map.groupBy(x.tasks, t => t.day.slice(0, 7));
  for (const [m, list] of months) {
    html += `<h3>${MON_LONG[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}</h3><ul class="tasks">${list.map(t => row(t)).join('')}</ul>`;
  }
  if (!x.tasks.length && !x.error) html += `<div class="empty">${x.since ? 'Nothing completed in the last 12 months' : 'Loading…'}</div>`;
  const older = x.years.filter(y => y <= Number(x.since.slice(0, 4)) && !x.opened.includes(y));
  if (x.since && older.length) html += `<div class="years">${older.map(y => link(String(y), String(y))).join('')}</div>`;
  return html + '</div>';
}

function row(t: DoneRow): string {
  const at = `data-space="${esc(t.space)}" data-id="${esc(t.id)}"`;
  const d = fromYmd(t.day);
  return `<li class="task done"><button class="check pr4" data-action="reopen-completed" ${at} aria-label="Done (reopen)" ${writable(t.space) ? '' : 'disabled'}><span class="ring">${icon.check(10)}</span></button>
    <div class="t-body" data-action="open-completed" ${at}><div class="t-title">${mdInline(t.title)}</div></div>
    <span class="t-day">${d.getDate()} ${MON_SHORT[d.getMonth()]}</span></li>`;
}

export async function reopenCompleted(space: string, id: string): Promise<void> {
  const res = await mutate(null, () => api<TaskResult>('POST', `/api/tasks/${enc(space)}/${enc(id)}/reopen`));
  const task = taskByKey(`${space}/${res.id}`);
  const project = task && projectOf(space, task.projectId);
  toast(project ? `Reopened in ${project.name}` : 'Reopened', task ? { action: 'Open', onAction: () => openDetail(task) } : {});
}

/** Open a done task: as usual while it is live, read-only from the archive. */
export async function openCompleted(space: string, id: string): Promise<void> {
  const live = taskByKey(`${space}/${id}`);
  if (live) { openDetail(live); return; }
  const href = itemHref('task', space, id), from = location.hash;
  let t: Task & { subtasks?: Task[] };
  try { t = await api('GET', `/api/tasks/${enc(space)}/${enc(id)}`); } catch (e) { toast((e as Error).message, { error: true }); dropAddress(href); return; }
  if (location.hash !== from) return; // gone elsewhere meanwhile
  const p = projectOf(space, t.projectId);
  const stamp = (s: string | null) => (s ? new Date(s).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  const box = el(`<div class="modal dialog event-dialog archived-task">
    <div class="ev-head"><button class="check pr4" data-r="reopen" ${writable(space) ? '' : 'disabled'} aria-label="Done (reopen)"><span class="ring done">${icon.check(10)}</span></button><h2>${mdInline(t.title)}</h2></div>
    <div class="faint">${p ? `${p.inbox ? icon.inbox(12) : hash(p.color, 12)} ${esc(p.name)} · ` : ''}Completed ${esc(stamp(t.done))}</div>
    ${t.description ? `<div class="md">${md(t.description)}</div>` : ''}
    ${t.subtasks?.length ? `<ul class="tasks">${t.subtasks.map(k => `<li class="task${k.done ? ' done' : ''}"><span class="check"><span class="ring">${icon.check(10)}</span></span><div class="t-body"><div class="t-title">${mdInline(k.title)}</div></div></li>`).join('')}</ul>` : ''}
    ${t.comments.map(c => `<div class="comment"><span class="avatar">${esc((c.author || '?')[0])}</span><div><div class="c-head"><b>${esc(c.author || 'Unknown')}</b>${esc(c.postedAt)}</div><div class="c-text">${mdInline(c.text)}</div></div></div>`).join('')}
    <div class="dialog-foot">${writable(space) ? '<button class="btn secondary" data-r="reopen">Reopen</button>' : ''}<button class="btn primary" data-r="close">Close</button></div></div>`);
  const layer = openLayer(box);
  setAddress(layer, href);
  box.querySelectorAll<HTMLElement>('[data-r=reopen]').forEach(b => { b.onclick = () => { layer.close(); void reopenCompleted(space, id); }; });
  box.querySelector<HTMLElement>('[data-r=close]')!.onclick = () => layer.close();
}
