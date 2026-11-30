// Task detail (modal on desktop, full screen on mobile) and project / section dialogs.
import {
  S, esc, enc, currentKey, icon, md, mdInline, tkey, taskByKey, childrenOf, projectOf, sectionOf, spaceOf, writable, fmtDate, dateTone,
  PRIORITY_NAMES, priorityColor, memberName, assignees, hash, api, mutate, rerender, colorOf, treeOf, inboxOf,
} from './core.js';
import { COLORS, byOrder } from '../lib/model.js';
import { openLayer, el, datePicker, priorityMenu, projectPicker, menu, toast, confirmDialog, locationLabel } from './pickers.js';
import { updateTask, completeTask, reopenTask, deleteTask, moveTask, duplicateTask, copyLink, addTask } from './actions.js';
import { taskRow } from './views.js';

let current = null; // {key, layer, box, draw}

export function openDetail(t) {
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
  current = { key: tkey(t), layer, box, draw: () => draw() };
  const flushEdits = () => box.querySelectorAll('[data-save]').forEach(x => x.dispatchEvent(new Event('change')));

  function draw() {
    if (!current || current.box !== box) return; // closed meanwhile
    if (!taskByKey(current.key) && taskByKey(currentKey(current.key))) { // renamed or moved
      current.key = currentKey(current.key);
      if (location.hash.startsWith('#/task/')) history.replaceState(null, '', `#/task/${current.key}`);
    }
    const t = taskByKey(current.key);
    if (!t) { layer.close(); return; }
    const ro = !writable(t.space);
    const p = projectOf(t.space, t.projectId);
    const sec = t.sectionId && sectionOf(t.space, t.sectionId);
    const parent = t.parentId && taskByKey(`${t.space}/${t.parentId}`);
    const kids = childrenOf(t);
    const sp = spaceOf(t.space);
    const idx = S.listKeys.indexOf(current.key);
    const prop = (label, valueHtml, k) => `<div class="prop"><div class="p-label">${label}</div>${k && !ro ? `<button class="p-value" data-k="${k}">${valueHtml}</button>` : `<div class="p-value">${valueHtml}</div>`}</div>`;
    const due = t.due ? `<span class="d-${dateTone(t.due.date.slice(0, 10))}" style="display:inline-flex;gap:4px;align-items:center">${icon.calendar(14)} ${esc(fmtDate(t.due.date))}${t.due.recurring ? ' ' + icon.repeat(12) + ' <span class="faint">' + esc(t.due.string) + '</span>' : ''}</span>` : '<span class="faint">No date</span>';
    const deadline = t.deadline ? `<span class="d-${dateTone(t.deadline) === 'overdue' ? 'overdue' : 'later'}" style="display:inline-flex;gap:4px;align-items:center">${icon.target(14)} ${esc(fmtDate(t.deadline))}</span>` : '<span class="faint">No deadline</span>';
    const src = t.source?.url ? `<a href="${esc(t.source.url)}" target="_blank" rel="noopener">${esc(t.source.url.replace(/^https?:\/\/(www\.)?/, ''))}</a>` : t.source ? `<span class="muted">${esc(t.source.type)}</span>` : '<span class="faint">Created here</span>';

    box.innerHTML = `
      <div class="detail-head"><span class="crumb">${p ? locationLabel(t.space, t.projectId, t.sectionId) : ''}${parent ? ` / <a href="#" data-k="parent">${esc(parent.title)}</a>` : ''}</span>
        <button class="icon-btn" data-k="prev" ${idx <= 0 ? 'disabled style="opacity:.3"' : ''} title="Previous">${icon.up()}</button>
        <button class="icon-btn" data-k="next" ${idx < 0 || idx >= S.listKeys.length - 1 ? 'disabled style="opacity:.3"' : ''} title="Next">${icon.down()}</button>
        ${ro ? '' : `<button class="icon-btn" data-k="more" title="More">${icon.more()}</button>`}
        <button class="icon-btn" data-k="close" title="Close">${icon.close()}</button></div>
      <div class="detail-body">
        <div class="detail-main">
          <div class="detail-title"><button class="check pr${t.priority}" data-k="complete" style="margin-top:2px" ${ro ? 'disabled' : ''}>
            <span class="ring" ${t.done ? 'style="background:var(--pc);color:var(--on-accent)"' : ''}>${icon.check(10)}</span></button>
            <textarea rows="1" data-save="title" ${ro ? 'readonly' : ''}>${esc(t.title)}</textarea></div>
          <div class="detail-desc">${ro ? `<div class="md">${md(t.description) || '<span class="faint">No description</span>'}</div>` : `<div class="md" data-k="edit-desc">${t.description ? md(t.description) : `<span class="faint">${icon.desc(14)} Description</span>`}</div>`}</div>
          <div class="detail-section"><h3>Sub-tasks ${kids.length ? `<span class="faint">${kids.filter(k => k.done).length}/${kids.length}</span>` : ''}</h3>
            <ul class="tasks">${kids.map(k => taskRow(k, {})).join('')}</ul>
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
          ${prop('Priority', `<span style="color:${priorityColor(t.priority)}">${icon.flag(14, t.priority < 4 ? 'currentColor' : 'none')}</span> P${t.priority}`, 'priority')}
          ${sp.members.length > 1 ? `<div class="prop"><div class="p-label">Assignee</div><div class="people">${sp.members.map(m => `<button class="person-toggle${assignees(t).includes(m.email) ? ' on' : ''}" data-email="${esc(m.email)}" aria-pressed="${assignees(t).includes(m.email)}" ${ro ? 'disabled' : ''}>${esc(m.name)}</button>`).join('')}</div></div>` : ''}
          ${prop('Source', src)}
          <div class="prop"><div class="p-label">History</div><div class="faint" style="font-size:12px">Created ${esc(fmtStamp(t.created))}<br>Updated ${esc(fmtStamp(t.updated))}${t.done ? '<br>Completed ' + esc(fmtStamp(t.done)) : ''}</div></div>
        </div>
      </div>`;

    const title = box.querySelector('[data-save=title]');
    const autosize = x => { x.style.height = 'auto'; x.style.height = x.scrollHeight + 'px'; };
    requestAnimationFrame(() => autosize(title));
    title.oninput = () => autosize(title);
    title.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); title.blur(); } };
    let savedTitle = t.title; // change and blur both fire: send once (a rename changes the task's id)
    title.onchange = () => { const v = title.value.replace(/\s+/g, ' ').trim(); if (v && v !== savedTitle) { savedTitle = v; updateTask(t, { title: v }); } };
    title.onblur = title.onchange;

    const on = (k, fn) => box.querySelector(`[data-k="${k}"]`)?.addEventListener('click', fn);
    on('close', () => layer.close());
    on('prev', () => { current.key = S.listKeys[idx - 1]; draw(); });
    on('next', () => { current.key = S.listKeys[idx + 1]; draw(); });
    on('parent', e => { e.preventDefault(); current.key = tkey(parent); draw(); });
    on('complete', () => (t.done ? reopenTask(t) : completeTask(t)).then(() => { if (taskByKey(current?.key)) draw(); }));
    on('project', e => projectPicker(e.currentTarget, { current: t, onPick: async dest => {
      const res = await moveTask(t, dest);
      if (res?.renamed) current.key = res.renamed.to;
      draw();
    } }));
    on('date', e => datePicker(e.currentTarget, { value: t.due, onPick: due => updateTask(t, { due }).then(draw) }));
    on('deadline', e => datePicker(e.currentTarget, { value: t.deadline, mode: 'deadline', onPick: deadline => updateTask(t, { deadline }).then(draw) }));
    on('priority', e => priorityMenu(e.currentTarget, { value: t.priority, onPick: priority => updateTask(t, { priority }).then(draw) }));
    box.querySelectorAll('.person-toggle').forEach(b => b.addEventListener('click', () => { // toggle one person; order as in the Space
      const set = new Set(assignees(t));
      set.has(b.dataset.email) ? set.delete(b.dataset.email) : set.add(b.dataset.email);
      updateTask(t, { assignee: sp.members.map(m => m.email).filter(e => set.has(e)) }).then(draw);
    }));
    on('more', e => menu(e.currentTarget, [
      { label: 'Duplicate', icon: icon.copy(16), onClick: () => duplicateTask(t) },
      { label: 'Copy link', icon: icon.link(16), onClick: () => copyLink(t) },
      '-',
      { label: 'Delete', icon: icon.trash(16), danger: true, onClick: async () => { if (await deleteTask(t)) layer.close(); } },
    ]));
    on('edit-desc', e => {
      if (e.target.closest('a')) return;
      const wrap = box.querySelector('.detail-desc');
      wrap.innerHTML = `<textarea data-save="description" placeholder="Description">${esc(t.description)}</textarea><div class="faint" style="font-size:12px">Markdown. ⌘Enter to save, Esc to cancel.</div>`;
      const ta = wrap.querySelector('textarea');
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
      const b = e.currentTarget;
      const input = el('<input class="inline-input" placeholder="Sub-task name, Enter to add" style="width:100%">');
      b.replaceWith(input);
      input.focus();
      input.onkeydown = async ev => {
        if (ev.key === 'Escape') { ev.stopPropagation(); draw(); }
        if (ev.key === 'Enter' && input.value.trim()) {
          const title = input.value.trim();
          input.value = '';
          await addTask({ space: t.space, title, projectId: t.projectId, sectionId: t.sectionId, parentId: t.id });
          draw();
          box.querySelector('[data-k=add-sub]')?.click();
        }
      };
    });
    const ct = box.querySelector('[data-k=comment-text]');
    const sendComment = async () => {
      const text = ct.value.trim();
      if (!text) return;
      await mutate(null, () => api('POST', `/api/tasks/${t.space}/${enc(t.id)}/comments`, { text }));
      draw();
    };
    on('comment', sendComment);
    ct?.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) sendComment(); });
    ct?.addEventListener('input', () => { ct.style.height = 'auto'; ct.style.height = Math.min(ct.scrollHeight + 2, 320) + 'px'; });
    // Sub-task rows inside the detail.
    box.querySelectorAll('.detail-section .task').forEach(row => {
      row.addEventListener('click', e => {
        const k = row.dataset.key;
        const sub = taskByKey(k);
        if (e.target.closest('[data-action=complete]')) { e.stopPropagation(); (sub.done ? reopenTask(sub) : completeTask(sub)).then(draw); return; }
        if (e.target.closest('a')) return;
        e.stopPropagation();
        current.key = k;
        draw();
      });
    });
  }
  draw();
}

export function refreshDetail() {
  if (current && !current.box.contains(document.activeElement)) current.draw();
}
export const detailOpen = () => !!current;

function fmtStamp(s) {
  if (!s) return '';
  const d = new Date(s);
  if (isNaN(d)) return s;
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// ---------- project dialog ----------
export function projectDialog({ space, project = null, parentId = null }) {
  const p = project || { name: '', color: 'charcoal', parentId, favorite: false };
  const parents = treeOf(space).filter(({ p: x }) => !x.inbox && x.id !== p.id && !isDescendant(space, x.id, p.id));
  const box = el(`<div class="modal dialog"><h2>${project ? 'Edit project' : 'Add project'}</h2>
    <label class="field"><span>Name</span><input type="text" name="name" value="${esc(p.name)}" maxlength="120" ${p.inbox ? 'disabled' : ''}></label>
    <label class="field"><span>Color</span><select name="color">${Object.keys(COLORS).map(c => `<option value="${c}" ${c === p.color ? 'selected' : ''}>${c.replace('_', ' ')}</option>`).join('')}</select></label>
    ${p.inbox ? '' : `<label class="field"><span>Parent project</span><select name="parentId"><option value="">No parent</option>${parents.map(({ p: x, depth }) => `<option value="${esc(x.id)}" ${x.id === p.parentId ? 'selected' : ''}>${'  '.repeat(depth)}${esc(x.name)}</option>`).join('')}</select></label>`}
    <label class="check-field"><input type="checkbox" name="favorite" ${p.favorite ? 'checked' : ''}> Add to favorites</label>
    <div class="dialog-foot"><button class="btn secondary" data-r="cancel">Cancel</button><button class="btn primary" data-r="ok">${project ? 'Save' : 'Add'}</button></div></div>`);
  const layer = openLayer(box);
  const f = n => box.querySelector(`[name=${n}]`);
  const swatch = () => { f('color').style.borderLeft = `6px solid ${colorOf(f('color').value)}`; };
  f('color').onchange = swatch; swatch();
  f('name').focus();
  const save = async () => {
    const body = { name: f('name').value.trim() || p.name, color: f('color').value, favorite: f('favorite').checked };
    if (!p.inbox) body.parentId = f('parentId').value || null;
    if (!body.name) return f('name').focus();
    layer.close();
    if (project) {
      const res = await mutate(null, () => api('PATCH', `/api/projects/${space}/${enc(p.id)}`, body));
      if (res?.renamed && location.hash === `#/project/${space}/${p.id}`) location.hash = `#/project/${res.renamed.to}`;
    }
    else {
      const res = await mutate(null, () => api('POST', '/api/projects', { space, ...body }));
      location.hash = `#/project/${space}/${res.id}`;
    }
  };
  box.querySelector('[data-r=ok]').onclick = save;
  box.querySelector('[data-r=cancel]').onclick = () => layer.close();
  f('name').onkeydown = e => { if (e.key === 'Enter') save(); };
}

function isDescendant(space, id, ancestor) {
  for (let x = S.projects.find(p => p.space === space && p.id === id); x; x = S.projects.find(p => p.space === space && p.id === x.parentId)) if (x.id === ancestor) return true;
  return false;
}

export function projectMenu(anchor, space, id) {
  const p = projectOf(space, id);
  const siblings = S.projects.filter(x => x.space === space && (x.parentId || null) === (p.parentId || null) && !x.inbox).sort(byOrder);
  const i = siblings.indexOf(p);
  const move = d => {
    const ids = siblings.map(x => x.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    mutate(null, () => api('POST', '/api/reorder', { space, kind: 'projects', ids }));
  };
  menu(anchor, [
    { label: 'Edit project', icon: icon.edit(16), onClick: () => projectDialog({ space, project: p }) },
    { label: p.favorite ? 'Remove from favorites' : 'Add to favorites', icon: icon.star(16), onClick: () => mutate(null, () => api('PATCH', `/api/projects/${space}/${enc(id)}`, { favorite: !p.favorite })) },
    { label: 'Add section', icon: icon.section(16), onClick: () => sectionDialog({ space, projectId: id }) },
    ...(p.inbox ? [] : [{ label: 'Add sub-project', icon: icon.plus(16), onClick: () => projectDialog({ space, parentId: id }) }]),
    ...(i > 0 ? [{ label: 'Move up', icon: icon.up(16), onClick: () => move(-1) }] : []),
    ...(i >= 0 && i < siblings.length - 1 ? [{ label: 'Move down', icon: icon.down(16), onClick: () => move(1) }] : []),
    ...(p.inbox ? [] : ['-', { label: 'Delete project', icon: icon.trash(16), danger: true, onClick: async () => {
      const n = S.tasks.filter(t => t.space === space && t.projectId === id && !t.done).length;
      if (!(await confirmDialog('Delete project?', `<b>${esc(p.name)}</b>, its sub-projects and ${n} open task${n === 1 ? '' : 's'} will be deleted. (Git history keeps a copy.)`))) return;
      await mutate(null, () => api('DELETE', `/api/projects/${space}/${enc(id)}`));
      location.hash = '#/inbox';
    } }]),
  ]);
}

export function sectionDialog({ space, projectId, section = null }) {
  const box = el(`<div class="modal dialog"><h2>${section ? 'Rename section' : 'Add section'}</h2>
    <label class="field"><span>Name</span><input type="text" name="name" value="${esc(section?.name || '')}" maxlength="120"></label>
    <div class="dialog-foot"><button class="btn secondary" data-r="cancel">Cancel</button><button class="btn primary" data-r="ok">${section ? 'Save' : 'Add section'}</button></div></div>`);
  const layer = openLayer(box);
  const input = box.querySelector('input');
  input.focus();
  const save = async () => {
    const name = input.value.trim();
    if (!name) return input.focus();
    layer.close();
    if (section) await mutate(null, () => api('PATCH', `/api/sections/${space}/${enc(section.id)}`, { name }));
    else await mutate(null, () => api('POST', '/api/sections', { space, projectId, name }));
  };
  box.querySelector('[data-r=ok]').onclick = save;
  box.querySelector('[data-r=cancel]').onclick = () => layer.close();
  input.onkeydown = e => { if (e.key === 'Enter') save(); };
}

export function sectionMenu(anchor, space, id) {
  const x = sectionOf(space, id);
  menu(anchor, [
    { label: 'Rename section', icon: icon.edit(16), onClick: () => sectionDialog({ space, projectId: x.projectId, section: x }) },
    '-',
    { label: 'Delete section', icon: icon.trash(16), danger: true, onClick: async () => {
      const n = S.tasks.filter(t => t.space === space && t.sectionId === id && !t.done).length;
      if (await confirmDialog('Delete section?', `<b>${esc(x.name)}</b> and its ${n} task${n === 1 ? '' : 's'} will be deleted.`)) await mutate(null, () => api('DELETE', `/api/sections/${space}/${enc(id)}`));
    } },
  ]);
}
