// Task detail (modal on desktop, full screen on mobile) and project / section dialogs.
import {
  S, enc, occurrenceLabel, currentKey, tkey, taskByKey, childrenOf, projectOf, sectionOf, spaceOf, writable, fmtDate, dateTone, named, treeOf, remindable, remindLabel,
} from './core.ts';
import { api, mutate } from './api.ts';
import { esc, md, mdInline, priorityColor, colorOf, SIZE_NAMES } from './markup.ts';
import { icon } from './icons.ts';
import { COLORS, byOrder } from '../shared/model.ts';
import { openLayer, el, datePicker, priorityMenu, projectPicker, menu, confirmDialog, locationLabel, toast } from './pickers.ts';
import { SIZES } from '../shared/model.ts';
import { updateTask, completeTask, reopenTask, tickAgain, deleteTask, moveTask, duplicateTask, copyLink, addTask } from './actions.ts';
import { taskRow } from './views.ts';
import { chipHtml, goalDialog, goalLock, goalMenu, goalSpacesOf, goalsProp, goalsServed, sameGoal, setGoalLink } from './goal-edit.ts';
import { refTo } from '../shared/ids.ts';
import type { Layer } from './pickers.ts';
import type { Task, Project, Section, Renamed, Size } from '../shared/types.ts';

// instance: the due date of the task when it was opened, the one its check circle stands for. A
// repeating task moves on when completed; the circle stays filled for that instance (a second tap
// undoes it) instead of completing the next one.
let current: { key: string; layer: Layer; box: HTMLElement; draw: () => void; instance: { key: string; due: string | null } | null; ticksOpen: boolean } | null = null;

export function openDetail(t: Task): void {
  if (current) { current.key = tkey(t); current.draw(); return; }
  const box = el('<div class="modal detail"></div>');
  const layer = openLayer(box, {
    full: true,
    onClose: () => {
      flushEdits();
      current = null;
      if (location.hash.startsWith('#/task/')) history.replaceState(null, '', S.returnHash || '#/today');
    },
  });
  current = { key: tkey(t), layer, box, draw: () => draw(), instance: null, ticksOpen: false };
  const flushEdits = () => box.querySelectorAll('[data-save]').forEach(x => x.dispatchEvent(new Event('change')));

  function draw(): void {
    if (!current || current.box !== box) return; // closed meanwhile
    const cur = current; // for the handlers below (they only run while this detail is open)
    if (!taskByKey(current.key) && taskByKey(currentKey(current.key))) { // renamed or moved
      current.key = currentKey(current.key);
      if (location.hash.startsWith('#/task/')) history.replaceState(null, '', `#/task/${current.key}`);
    }
    const t = taskByKey(current.key);
    if (!t) { layer.close(); return; }
    if (current.instance?.key !== current.key) { current.instance = { key: current.key, due: t.due?.date ?? null }; current.ticksOpen = false; }
    const instance = current.instance.due;
    const movedOn = !!(t.due?.recurring && instance && t.due.date > instance);
    const instanceDone = !t.done && !!instance && !!t.ticks?.last.some(x => x.due === instance);
    const ro = !writable(t.space);
    const p = projectOf(t.space, t.projectId);
    const parent = t.parentId && taskByKey(`${t.space}/${t.parentId}`);
    const kids = childrenOf(t);
    const sp = spaceOf(t.space);
    if (!sp) throw new Error('space not found');
    const idx = S.listKeys.indexOf(current.key);
    const prop = (label: string, valueHtml: string, k?: string) => `<div class="prop"><div class="p-label">${label}</div>${k && !ro ? `<button class="p-value" data-k="${k}">${valueHtml}</button>` : `<div class="p-value">${valueHtml}</div>`}</div>`;
    const due = t.due ? `<span class="d-${dateTone(t.due.date.slice(0, 10))}" style="display:inline-flex;gap:4px;align-items:center">${icon.calendar(14)} ${esc(fmtDate(t.due.date))}${t.due.recurring ? ' ' + icon.repeat(12) + ' <span class="faint">' + esc(t.due.string) + '</span>' : ''}</span>` : '<span class="faint">No date</span>';
    const deadline = t.deadline ? `<span class="d-${dateTone(t.deadline) === 'overdue' ? 'overdue' : 'later'}" style="display:inline-flex;gap:4px;align-items:center">${icon.target(14)} ${esc(fmtDate(t.deadline))}</span>` : '<span class="faint">No deadline</span>';
    // Until: for repeating items (a recurring date, a fixed time, a cadence or an aim) or when set
    const repeats = !!(t.due?.recurring || (t.at && /^every/i.test(t.at)) || t.cadence || t.aim);
    const until = t.until ? `<span class="d-${dateTone(t.until) === 'overdue' ? 'overdue' : 'later'}" style="display:inline-flex;gap:4px;align-items:center">${icon.repeat(14)} ${esc(fmtDate(t.until))}</span>` : '<span class="faint">No end</span>';
    // Reminder: a bell for each member with Google Tasks connected (each their own push)
    const bells = remindable(t.space);
    const remindFields = { due: t.due?.date ?? null, deadline: t.deadline, remindAt: t.remindAt, slot: t.slot };
    const meIn = sp.members.some(m => m.email.toLowerCase() === S.user?.email.toLowerCase());
    const reminder = bells.length
      ? `<div class="prop"><div class="p-label">Reminder${t.remind.length ? ` <span class="faint">${esc(remindLabel(t.space, remindFields, t.remind[0]) || 'needs a date')}</span>` : ''}</div>
        <div class="people">${bells.map(m => { const on = t.remind.some(e => e.toLowerCase() === m.email.toLowerCase()); return `<button class="person-toggle${on ? ' on' : ''}" data-bell="${esc(m.email)}" aria-pressed="${on}" ${ro ? 'disabled' : ''}>${icon.bell(12, on ? 'currentColor' : 'none')} ${esc(m.name)}</button>`; }).join('')}</div>
        ${t.remind.length && !ro ? `<input class="detail-name remind-at" data-save="remindAt" value="${esc(t.remindAt || '')}" placeholder="Time: 09:30, or 2026-12-28 09:30" title="When the push comes; empty: the planned time, the slot's start or your default">` : ''}</div>`
      : S.reminders.on && meIn && !ro ? prop('Reminder', '<a href="/#/settings/reminders" target="_blank">Connect Google Tasks</a>') : '';
    const src = t.source?.url ? `<a href="${esc(t.source.url)}" target="_blank" rel="noopener">${esc(t.source.url.replace(/^https?:\/\/(www\.)?/, ''))}</a>` : t.source ? `<span class="muted">${esc(t.source.type)}</span>` : '<span class="faint">Created here</span>';

    box.innerHTML = `
      <div class="detail-head"><span class="crumb">${p ? locationLabel(t.space, t.projectId, t.sectionId) : ''}${parent ? ` / <a href="#" data-k="parent">${esc(parent.title)}</a>` : ''}</span>
        <button class="icon-btn" data-k="prev" ${idx <= 0 ? 'disabled style="opacity:.3"' : ''} title="Previous">${icon.up()}</button>
        <button class="icon-btn" data-k="next" ${idx < 0 || idx >= S.listKeys.length - 1 ? 'disabled style="opacity:.3"' : ''} title="Next">${icon.down()}</button>
        ${ro ? '' : `<button class="icon-btn" data-k="more" title="More">${icon.more()}</button>`}
        <button class="icon-btn" data-k="close" title="Close">${icon.close()}</button></div>
      <div class="detail-body">
        <div class="detail-main">
          <div class="detail-title"><button class="check pr${t.priority}" data-k="complete" style="margin-top:2px" aria-label="${t.done || instanceDone ? 'Done (reopen)' : 'Complete'}" ${ro ? 'disabled' : ''}>
            <span class="ring${t.done || instanceDone ? ' done' : ''}">${icon.check(10)}</span></button>
            <textarea rows="1" data-save="title" ${ro ? 'readonly' : ''}>${esc(t.title)}</textarea>${t.due?.recurring && instance ? `<span class="detail-instance">for ${esc(occurrenceLabel(instance))}</span>` : ''}</div>
          ${ro && !t.name ? '' : `<input class="detail-name" data-save="name" maxlength="30" value="${esc(t.name || '')}" placeholder="Name: what you call it, for the dashboard" title="Shown on the dashboard in place of the title" ${ro ? 'readonly' : ''}>`}
          <div class="detail-desc">${ro ? `<div class="md">${md(t.description) || '<span class="faint">No description</span>'}</div>` : `<div class="md" data-k="edit-desc">${t.description ? md(t.description) : `<span class="faint">${icon.desc(14)} Description</span>`}</div>`}</div>
          <div class="detail-section"><h3>Sub-tasks ${kids.length ? `<span class="faint">${kids.filter(k => k.done).length}/${kids.length}</span>` : ''}</h3>
            <ul class="tasks">${kids.map(k => taskRow(k, { showSize: true })).join('')}</ul>
            ${ro ? '' : `<button class="add-row" data-k="add-sub"><span class="plus">${icon.plus(16)}</span>Add sub-task</button>`}</div>
          <div class="detail-section"><h3>Comments ${t.comments?.length ? `<span class="faint">${t.comments.length}</span>` : ''}</h3>
            ${(t.comments || []).map(c => `<div class="comment"><span class="avatar">${esc((c.author || '?')[0])}</span><div><div class="c-head"><b>${esc(c.author || 'Unknown')}</b>${esc(fmtStamp(c.postedAt))}</div><div class="c-text">${mdInline(c.text)}</div></div></div>`).join('')}
            ${ro ? '' : `<div class="comment-input"><textarea rows="3" placeholder="Comment · ⌘Enter to send" data-k="comment-text"></textarea><div class="comment-bar"><button class="btn primary" data-k="comment">Comment</button></div></div>`}</div>
        </div>
        <div class="detail-side">
          ${S.spaces.length > 1 ? prop('Space', esc(sp.name)) : ''}
          ${prop('Project', p ? locationLabel(t.space, t.projectId, t.sectionId) : '', 'project')}
          ${prop('Date', due, 'date')}
          ${prop('Deadline', deadline, 'deadline')}
          ${reminder}
          ${repeats || t.until ? prop('Planned until', until, 'until') : ''}
          ${prop('Priority', `<span style="color:${priorityColor(t.priority)}">${icon.flag(14, t.priority < 4 ? 'currentColor' : 'none')}</span> P${t.priority}`, 'priority')}
          <div class="prop size-pick">${SIZES.map(s => `<button class="chip size${t.size === s ? ' on' : ''}" data-size="${s}" aria-pressed="${t.size === s}" title="${SIZE_NAMES[s]}" ${ro ? 'disabled' : ''}>${s}</button>`).join('')}</div>
          ${sp.members.length > 1 ? `<div class="prop"><div class="p-label">Who${t.who == null ? ' <span class="faint">(not decided)</span>' : ''}</div><div class="people">${[{ email: 'all', name: 'All', on: t.who === 'all' }, ...sp.members.map(m => ({ email: m.email, name: m.name, on: named(t).includes(m.email) }))].map(m => `<button class="person-toggle${m.on ? ' on' : ''}" data-email="${esc(m.email)}" aria-pressed="${m.on}" ${ro ? 'disabled' : ''}>${esc(m.name)}</button>`).join('')}</div></div>` : ''}
          ${goalSpacesOf(t.space).length ? goalsProp(t.space, t.id) : ''}
          ${prop('Source', src)}
          <div class="prop"><div class="p-label">History</div><div class="faint" style="font-size:12px">Created ${esc(fmtStamp(t.created))}<br>Updated ${esc(fmtStamp(t.updated))}${t.done ? '<br>Completed ' + esc(fmtStamp(t.done)) : ''}</div>${t.ticks?.count ? ticksHtml(t.ticks, current.ticksOpen, ro) : ''}</div>
        </div>
      </div>`;

    const title = box.querySelector<HTMLTextAreaElement>('[data-save=title]')!;
    const autosize = (x: HTMLElement) => { x.style.height = 'auto'; x.style.height = x.scrollHeight + 'px'; };
    requestAnimationFrame(() => autosize(title));
    title.oninput = () => autosize(title);
    title.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); title.blur(); } };
    let savedTitle = t.title; // change and blur both fire: send once (a rename changes the task's id)
    title.onchange = () => { const v = title.value.replace(/\s+/g, ' ').trim(); if (v && v !== savedTitle) { savedTitle = v; updateTask(t, { title: v }); } };
    title.onblur = title.onchange;
    const name = box.querySelector<HTMLInputElement>('[data-save=name]');
    if (name && !ro) {
      let savedName = t.name || '';
      name.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); name.blur(); } };
      name.onchange = () => { const v = name.value.replace(/\s+/g, ' ').trim(); if (v !== savedName) { savedName = v; updateTask(t, { name: v || null }); } };
    }

    const on = (k: string, fn: (e: MouseEvent) => void) => box.querySelector<HTMLElement>(`[data-k="${k}"]`)?.addEventListener('click', fn);
    on('close', () => layer.close());
    on('prev', () => { cur.key = S.listKeys[idx - 1]; draw(); });
    on('next', () => { cur.key = S.listKeys[idx + 1]; draw(); });
    on('parent', e => { e.preventDefault(); if (parent) cur.key = tkey(parent); draw(); });
    on('complete', () => {
      const done = t.done ? reopenTask(t) : instanceDone && instance ? reopenTask(t, instance) : movedOn && instance ? tickAgain(t, instance) : completeTask(t, null, instance);
      draw(); // the change is already applied here: the circle shows it at once
      done.catch(() => {}).then(() => { if (current && taskByKey(current.key)) draw(); });
    });
    on('ticks', () => { cur.ticksOpen = !cur.ticksOpen; draw(); });
    box.querySelectorAll<HTMLElement>('[data-tick]').forEach(b => b.addEventListener('click', () => {
      const x = t.ticks!.last.find(y => y.due === b.dataset.tick)!; // rendered with each tick
      menu(b, [{ label: 'Not done', icon: icon.close(16), onClick: async () => {
        await reopenTask(t, x.due);
        draw();
        toast(`Not done: ${occurrenceLabel(x.due)}`, { action: 'Undo', onAction: () => { const now = taskByKey(currentKey(tkey(t))); if (now) tickAgain(now, x.due, x.at).then(draw, () => {}); } });
      } }]);
    }));
    on('project', e => projectPicker(e.currentTarget as Element, { current: t, onPick: async dest => {
      const res = await moveTask(t, dest);
      if (res && 'renamed' in res && res.renamed) cur.key = res.renamed.to;
      draw();
    } }));
    on('date', e => datePicker(e.currentTarget as Element, { value: t.due, onPick: due => { cur.instance = null; return updateTask(t, { due }).then(draw); } })); // a new date: a new instance
    on('deadline', e => datePicker(e.currentTarget as Element, { value: t.deadline, mode: 'deadline', onPick: deadline => updateTask(t, { deadline }).then(draw) }));
    on('until', e => datePicker(e.currentTarget as Element, { value: t.until, mode: 'deadline', onPick: until => updateTask(t, { until }).then(draw) }));
    on('goals', e => goalMenu(e.currentTarget as Element, t.space, goalsServed(t.space, t.id).own,
      (goal, linked) => { setGoalLink(goal, t.space, t.id, linked).then(draw, () => {}); }, own => goalDialog(own, null, { links: [{ path: refTo(own, t.space, t.id), title: t.title }] })));
    on('priority', e => priorityMenu(e.currentTarget as Element, { value: t.priority, onPick: priority => updateTask(t, { priority }).then(draw) }));
    box.querySelectorAll<HTMLElement>('[data-size]').forEach(b => b.addEventListener('click', () => { // the lit one clears it
      const s = b.dataset.size as Size;
      updateTask(t, { size: t.size === s ? null : s }).then(draw);
    }));
    box.querySelectorAll<HTMLElement>('.person-toggle').forEach(b => b.addEventListener('click', () => { // All, or toggle one person; order as in the Space
      const email = b.dataset.email!; // rendered with each toggle
      if (email === 'all') { updateTask(t, { who: t.who === 'all' ? null : 'all' }).then(draw); return; }
      const set = new Set(named(t));
      set.has(email) ? set.delete(email) : set.add(email);
      const who = sp.members.map(m => m.email).filter(e => set.has(e));
      updateTask(t, { who: who.length ? who : null }).then(draw);
    }));
    box.querySelectorAll<HTMLElement>('[data-bell]').forEach(b => b.addEventListener('click', () => { // one person's bell
      const email = b.dataset.bell!; // rendered with each bell
      const set = new Set(t.remind.map(e => e.toLowerCase()));
      set.has(email.toLowerCase()) ? set.delete(email.toLowerCase()) : set.add(email.toLowerCase());
      updateTask(t, { remind: sp.members.map(m => m.email).filter(e => set.has(e.toLowerCase())) }).then(draw);
    }));
    const remindAt = box.querySelector<HTMLInputElement>('[data-save=remindAt]');
    if (remindAt) {
      let saved = t.remindAt || '';
      remindAt.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); remindAt.blur(); } };
      remindAt.onchange = () => {
        const v = remindAt.value.trim().replace(/(^|\s)(\d):/, (_, a: string, h: string) => `${a}0${h}:`); // 9:30 -> 09:30
        if (v === saved) return;
        if (v && !/^(\d{4}-\d{2}-\d{2} )?\d{2}:\d{2}$/.test(v)) { toast('A time as 09:30, or a date and time as 2026-12-28 09:30', { error: true }); return; }
        saved = v;
        updateTask(t, { remindAt: v || null }).then(draw);
      };
    }
    on('more', e => menu(e.currentTarget as Element, [
      { label: 'Duplicate', icon: icon.copy(16), onClick: () => duplicateTask(t) },
      { label: 'Copy link', icon: icon.link(16), onClick: () => copyLink(t) },
      '-',
      { label: 'Delete', icon: icon.trash(16), danger: true, onClick: async () => { if (await deleteTask(t)) layer.close(); } },
    ]));
    on('edit-desc', e => {
      if ((e.target as Element).closest('a')) return;
      const wrap = box.querySelector<HTMLElement>('.detail-desc')!;
      wrap.innerHTML = `<textarea data-save="description" placeholder="Description">${esc(t.description)}</textarea><div class="faint" style="font-size:12px">Markdown. ⌘Enter to save, Esc to cancel.</div>`;
      const ta = wrap.querySelector('textarea')!;
      ta.focus();
      autosize(ta);
      ta.oninput = () => autosize(ta);
      let done = false;
      const save = () => { if (done) return; done = true; if (ta.value !== t.description) updateTask(t, { description: ta.value }).then(draw); else draw(); };
      ta.onchange = save;
      ta.onblur = save;
      ta.onkeydown = ev => {
        if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); save(); }
        if (ev.key === 'Escape') { ev.stopPropagation(); done = true; draw(); }
      };
    });
    on('add-sub', e => {
      const b = e.currentTarget as HTMLElement;
      const input = el<HTMLInputElement>('<input class="inline-input" placeholder="Sub-task name, Enter to add" style="width:100%">');
      b.replaceWith(input);
      input.focus();
      input.onkeydown = async ev => {
        if (ev.key === 'Escape') { ev.stopPropagation(); draw(); }
        if (ev.key === 'Enter' && input.value.trim()) {
          const title = input.value.trim();
          input.value = '';
          await addTask({ space: t.space, title, projectId: t.projectId, sectionId: t.sectionId, parentId: t.id });
          draw();
          box.querySelector<HTMLElement>('[data-k=add-sub]')?.click();
        }
      };
    });
    const ct = box.querySelector<HTMLTextAreaElement>('[data-k=comment-text]');
    const sendComment = async () => {
      const text = ct?.value.trim();
      if (!text) return;
      await mutate(null, () => api('POST', `/api/tasks/${enc(t.space)}/${enc(t.id)}/comments`, { text }));
      draw();
    };
    on('comment', sendComment);
    ct?.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) sendComment(); });
    ct?.addEventListener('input', () => { ct.style.height = 'auto'; ct.style.height = Math.min(ct.scrollHeight + 2, 320) + 'px'; });
    // Sub-task rows inside the detail.
    box.querySelectorAll<HTMLElement>('.detail-section .task').forEach(row => {
      row.addEventListener('click', e => {
        const k = row.dataset.key!; // task rows carry their key
        const sub = taskByKey(k);
        if ((e.target as Element).closest('[data-action=complete]')) {
          e.stopPropagation();
          if (!sub) throw new Error('task not found');
          (sub.done ? reopenTask(sub) : completeTask(sub)).then(draw);
          return;
        }
        if ((e.target as Element).closest('a')) return;
        e.stopPropagation();
        cur.key = k;
        draw();
      });
    });
  }
  draw();
}

/** In History: how often a repeating task was done; unfolded, the last ones, each a tap away from "Not done". */
function ticksHtml({ count, last }: NonNullable<Task['ticks']>, open: boolean, ro: boolean): string {
  const line = `Done ${count === 1 ? 'once' : `${count} times`}, last ${occurrenceLabel(last[0]!.due).slice(4)}`;
  return `<button class="quiet-link detail-ticks" data-k="ticks" aria-expanded="${open}">${esc(line)}</button>
    ${open ? `<div class="tick-list">${last.map(x => `<button data-tick="${esc(x.due)}" title="Done ${esc(x.at)}" ${ro ? 'disabled' : ''}>${icon.check(12)} ${esc(occurrenceLabel(x.due))}</button>`).join('')}</div>` : ''}`;
}

export function refreshDetail() {
  if (current && !current.box.contains(document.activeElement)) current.draw();
}
export const detailOpen = () => !!current;

function fmtStamp(s: string | null | undefined): string {
  if (!s) return '';
  const d = new Date(s);
  if (isNaN(d.getTime())) return s;
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// ---------- project dialog ----------
export function projectDialog({ space, project = null, parentId = null }: { space: string; project?: Project | null; parentId?: string | null }): void {
  const p: Pick<Project, 'name' | 'color' | 'parentId' | 'favorite'> & Partial<Pick<Project, 'id' | 'inbox'>> = project || { name: '', color: 'charcoal', parentId, favorite: false };
  const parents = treeOf(space).filter(({ p: x }) => !x.inbox && x.id !== p.id && !isDescendant(space, x.id, p.id));
  const box = el(`<div class="modal dialog"><h2>${project ? 'Edit project' : 'Add project'}</h2>
    <label class="field"><span>Name</span><input type="text" name="name" value="${esc(p.name)}" maxlength="120" ${p.inbox ? 'disabled' : ''}></label>
    <label class="field"><span>Color</span><select name="color">${Object.keys(COLORS).map(c => `<option value="${c}" ${c === p.color ? 'selected' : ''}>${c.replace('_', ' ')}</option>`).join('')}</select></label>
    ${p.inbox ? '' : `<label class="field"><span>Parent project</span><select name="parentId"><option value="">No parent</option>${parents.map(({ p: x, depth }) => `<option value="${esc(x.id)}" ${x.id === p.parentId ? 'selected' : ''}>${'  '.repeat(depth)}${esc(x.name)}</option>`).join('')}</select></label>`}
    ${goalSpacesOf(space).length ? '<div class="field"><span>Goals: completing its tasks is progress</span><div class="chips-row" data-r="goals"></div></div>' : ''}
    <label class="check-field"><input type="checkbox" name="favorite" ${p.favorite ? 'checked' : ''}> Add to favorites</label>
    <div class="dialog-foot"><button class="btn secondary" data-r="cancel">Cancel</button><button class="btn primary" data-r="ok">${project ? 'Save' : 'Add'}</button></div></div>`);
  const layer = openLayer(box);
  // The dialog's fields (parentId only when not the Inbox, and only read then).
  const f = <T extends HTMLElement = HTMLInputElement>(n: string) => box.querySelector<T>(`[name=${n}]`)!;
  const swatch = () => { f<HTMLSelectElement>('color').style.borderLeft = `6px solid ${colorOf(f<HTMLSelectElement>('color').value)}`; };
  f<HTMLSelectElement>('color').onchange = swatch; swatch();
  // Its goals: linked after the project is saved, by its id then.
  const linked = p.id ? goalsServed(space, p.id).own : [], chosen = [...linked];
  const goalChips = box.querySelector<HTMLElement>('[data-r=goals]');
  const drawGoals = () => {
    if (!goalChips) return;
    goalChips.innerHTML = chosen.map((g, i) => chipHtml(goalLock(g, space) + esc(g.title), g.title, i, 'goal')).join('') + '<button type="button" class="chip-btn" data-x="add">+ Goal</button>';
    goalChips.querySelectorAll<HTMLElement>('[data-x=goal]').forEach(b => { b.onclick = () => { chosen.splice(Number(b.dataset.i), 1); drawGoals(); }; });
    goalChips.querySelector<HTMLElement>('[data-x=add]')!.onclick = e => goalMenu(e.currentTarget as Element, space, chosen, (goal, on) => { if (on) chosen.push(goal); else chosen.splice(chosen.findIndex(g => sameGoal(g, goal)), 1); drawGoals(); });
  };
  drawGoals();
  const saveGoals = async (id: string) => {
    const has = (list: typeof chosen, g: typeof chosen[number]) => list.some(x => sameGoal(x, g));
    for (const g of linked) if (!has(chosen, g)) await setGoalLink(g, space, id, false);
    for (const g of chosen) if (!has(linked, g)) await setGoalLink(g, space, id, true);
  };
  f('name').focus();
  const save = async () => {
    const body: { name: string; color: string; favorite: boolean; parentId?: string | null } = { name: f('name').value.trim() || p.name, color: f<HTMLSelectElement>('color').value, favorite: f('favorite').checked };
    if (!p.inbox) body.parentId = f<HTMLSelectElement>('parentId').value || null;
    if (!body.name) return f('name').focus();
    layer.close();
    if (project) {
      const res = await mutate(null, () => api<Project & { renamed?: Renamed }>('PATCH', `/api/projects/${enc(space)}/${enc(project.id)}`, body)); // p is project here
      await saveGoals(res.id);
      if (res?.renamed && location.hash === `#/project/${space}/${p.id}`) location.hash = `#/project/${res.renamed.to}`;
    }
    else {
      const res = await mutate(null, () => api<Project>('POST', '/api/projects', { space, ...body }));
      await saveGoals(res.id);
      location.hash = `#/project/${space}/${res.id}`;
    }
  };
  box.querySelector<HTMLElement>('[data-r=ok]')!.onclick = save;
  box.querySelector<HTMLElement>('[data-r=cancel]')!.onclick = () => layer.close();
  f('name').onkeydown = e => { if (e.key === 'Enter') save(); };
}

function isDescendant(space: string, id: string, ancestor: string | undefined): boolean {
  for (let x = S.projects.find(p => p.space === space && p.id === id); x; x = S.projects.find(p => p.space === space && p.id === x?.parentId)) if (x.id === ancestor) return true;
  return false;
}

export function projectMenu(anchor: Element, space: string, id: string): void {
  const p = projectOf(space, id);
  if (!p) throw new Error('project not found');
  const siblings = S.projects.filter(x => x.space === space && (x.parentId || null) === (p.parentId || null) && !x.inbox).sort(byOrder);
  const i = siblings.indexOf(p);
  const move = (d: number) => {
    const ids = siblings.map(x => x.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    mutate(null, () => api('POST', '/api/reorder', { space, kind: 'projects', ids }));
  };
  menu(anchor, [
    { label: 'Edit project', icon: icon.edit(16), onClick: () => projectDialog({ space, project: p }) },
    { label: p.favorite ? 'Remove from favorites' : 'Add to favorites', icon: icon.star(16), onClick: () => mutate(null, () => api('PATCH', `/api/projects/${enc(space)}/${enc(id)}`, { favorite: !p.favorite })) },
    { label: 'Add section', icon: icon.section(16), onClick: () => sectionDialog({ space, projectId: id }) },
    ...(p.inbox ? [] : [{ label: 'Add sub-project', icon: icon.plus(16), onClick: () => projectDialog({ space, parentId: id }) }]),
    ...(i > 0 ? [{ label: 'Move up', icon: icon.up(16), onClick: () => move(-1) }] : []),
    ...(i >= 0 && i < siblings.length - 1 ? [{ label: 'Move down', icon: icon.down(16), onClick: () => move(1) }] : []),
    ...(p.inbox ? [] : ['-' as const, { label: 'Delete project', icon: icon.trash(16), danger: true, onClick: async () => {
      const n = S.tasks.filter(t => t.space === space && t.projectId === id && !t.done).length;
      if (!(await confirmDialog('Delete project?', `<b>${esc(p.name)}</b>, its sub-projects and ${n} open task${n === 1 ? '' : 's'} will be deleted. (Git history keeps a copy.)`))) return;
      await mutate(null, () => api('DELETE', `/api/projects/${enc(space)}/${enc(id)}`));
      location.hash = '#/inbox';
    } }]),
  ]);
}

export function sectionDialog({ space, projectId, section = null }: { space: string; projectId: string; section?: Section | null }): void {
  const box = el(`<div class="modal dialog"><h2>${section ? 'Rename section' : 'Add section'}</h2>
    <label class="field"><span>Name</span><input type="text" name="name" value="${esc(section?.name || '')}" maxlength="120"></label>
    <div class="dialog-foot"><button class="btn secondary" data-r="cancel">Cancel</button><button class="btn primary" data-r="ok">${section ? 'Save' : 'Add section'}</button></div></div>`);
  const layer = openLayer(box);
  const input = box.querySelector('input')!;
  input.focus();
  const save = async () => {
    const name = input.value.trim();
    if (!name) return input.focus();
    layer.close();
    if (section) await mutate(null, () => api('PATCH', `/api/sections/${enc(space)}/${enc(section.id)}`, { name }));
    else await mutate(null, () => api('POST', '/api/sections', { space, projectId, name }));
  };
  box.querySelector<HTMLElement>('[data-r=ok]')!.onclick = save;
  box.querySelector<HTMLElement>('[data-r=cancel]')!.onclick = () => layer.close();
  input.onkeydown = e => { if (e.key === 'Enter') save(); };
}

export function sectionMenu(anchor: Element, space: string, id: string): void {
  const x = sectionOf(space, id);
  if (!x) throw new Error('section not found');
  menu(anchor, [
    { label: 'Rename section', icon: icon.edit(16), onClick: () => sectionDialog({ space, projectId: x.projectId, section: x }) },
    '-',
    { label: 'Delete section', icon: icon.trash(16), danger: true, onClick: async () => {
      const n = S.tasks.filter(t => t.space === space && t.sectionId === id && !t.done).length;
      if (await confirmDialog('Delete section?', `<b>${esc(x.name)}</b> and its ${n} task${n === 1 ? '' : 's'} will be deleted.`)) await mutate(null, () => api('DELETE', `/api/sections/${enc(space)}/${enc(id)}`));
    } },
  ]);
}
