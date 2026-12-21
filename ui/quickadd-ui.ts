// Quick add: one text field with live EN/RU parsing, highlighted tokens and chips.
import { S, writable, homeSpace, inboxOf, fmtDate, dateTone, spaceOf, remindable, remindLabel } from './core.ts';
import { esc, priorityColor } from './markup.ts';
import { icon } from './icons.ts';
import { parseQuickAdd } from '../shared/quickadd.ts';
import { openLayer, el, datePicker, priorityMenu, projectPicker, confirmDialog, toast, locationLabel } from './pickers.ts';
import { addTask } from './actions.ts';
import type { Layer, Loc } from './pickers.ts';
import type { NewTask } from './actions.ts';
import type { Due, Ymd } from '../shared/types.ts';
import type { QuickAdd, TokenType } from '../shared/quickadd.ts';

export interface QuickAddDefaults { space?: string; projectId?: string; sectionId?: string; parentId?: string; date?: string }
// Values picked by hand (chips, project button); they win over the parsed text.
interface Picked { due: Due | null; deadline: Ymd | null; priority: number; loc: Loc }

const parseProjects = () => S.projects.filter(p => writable(p.space)).map(p => ({
  key: `${p.space}/${p.id}`, name: p.name, space: p.space, id: p.id,
  sections: S.sections.filter(x => x.space === p.space && x.projectId === p.id).map(x => ({ key: x.id, id: x.id, name: x.name })),
}));

export function openQuickAdd(defaults: QuickAddDefaults = {}): Layer | void {
  const space = defaults.space && writable(defaults.space) ? defaults.space : homeSpace();
  if (!space || !writable(space)) return toast('You have read-only access', { error: true });
  const def = {
    space, projectId: defaults.projectId || inboxOf(space)?.id, sectionId: defaults.sectionId || null, parentId: defaults.parentId || null,
    due: defaults.date ? { date: defaults.date, string: '', recurring: false } : null,
  };
  // who: one person, 'all', or '' (not decided); several people are set in the task's details
  const st: { skip: TokenType[]; manual: Partial<Picked>; parsed: QuickAdd<ReturnType<typeof parseProjects>[number]> | null; who: string; bell: boolean } = { skip: [], manual: {}, parsed: null, who: '', bell: false };
  // The bell: a reminder for me through Google Tasks, when I have it connected in that Space
  const myBell = (space: string) => remindable(space).find(m => m.email.toLowerCase() === S.user?.email.toLowerCase());
  // st.parsed is set by the first draw(), before anything else reads it.
  const getParsed = () => { if (!st.parsed) throw new Error('quick add not drawn yet'); return st.parsed; };
  const projects = parseProjects();

  const box = el(`<div class="modal"><div class="qa">
      <div class="qa-field"><div class="backdrop"></div><input placeholder="Task name" autocomplete="off" spellcheck="true" enterkeyhint="send"></div>
      <textarea class="qa-desc" rows="1" placeholder="Description"></textarea>
      <div class="qa-chips"></div></div>
    <div class="qa-foot"><button class="proj-btn" data-k="project"></button><select class="who-pick" data-k="who" aria-label="Who" hidden></select><span class="grow"></span>
      <button class="btn secondary" data-k="cancel">Cancel</button><button class="btn primary" data-k="submit" disabled>Add task</button></div></div>`);
  const input = box.querySelector('input')!;
  const back = box.querySelector<HTMLElement>('.backdrop')!;
  const desc = box.querySelector<HTMLTextAreaElement>('.qa-desc')!;
  const chips = box.querySelector<HTMLElement>('.qa-chips')!;
  const submitBtn = box.querySelector<HTMLButtonElement>('[data-k=submit]')!;
  const projBtn = box.querySelector<HTMLButtonElement>('[data-k=project]')!;
  const whoPick = box.querySelector<HTMLSelectElement>('[data-k=who]')!;
  whoPick.onchange = () => { st.who = whoPick.value; whoPick.classList.toggle('set', !!st.who); input.focus(); };
  // Who: only in shared Spaces; the choices follow the Space the task goes to.
  let whoSpace = '';
  const drawWho = (space: string) => {
    if (space === whoSpace) return;
    whoSpace = space;
    const members = spaceOf(space)?.members ?? [];
    whoPick.hidden = members.length < 2;
    if (!members.some(m => m.email === st.who) && st.who !== 'all') st.who = '';
    whoPick.innerHTML = `<option value="">Who?</option><option value="all">All</option>${members.map(m => `<option value="${esc(m.email)}">${esc(m.name)}</option>`).join('')}`;
    whoPick.value = st.who;
    whoPick.classList.toggle('set', !!st.who);
  };

  const value = () => {
    const p = getParsed();
    const pick = <K extends keyof Picked>(k: K, parsed: Picked[K] | null, dflt: Picked[K]) => (k in st.manual ? st.manual[k] as Picked[K] : parsed ?? dflt);
    const loc: { space: string; projectId?: string; sectionId: string | null } = st.manual.loc || (p.project ? { space: p.project.space, projectId: p.project.id, sectionId: p.section?.id || null } : { space: def.space, projectId: def.projectId, sectionId: def.sectionId });
    return {
      title: p.title, due: pick('due', p.due, def.due), deadline: pick('deadline', p.deadline, null),
      priority: pick('priority', p.priority, 4), loc, source: (k: keyof Picked, parsed: unknown) => (k in st.manual ? 'manual' : parsed != null ? 'parsed' : 'default'),
    };
  };

  const draw = () => {
    st.parsed = parseQuickAdd(input.value, { projects, skip: st.skip });
    let html = '', pos = 0;
    for (const t of st.parsed.tokens) { html += esc(input.value.slice(pos, t.start)) + `<span class="tok">${esc(input.value.slice(t.start, t.end))}</span>`; pos = t.end; }
    back.innerHTML = html + esc(input.value.slice(pos)) + ' ';
    back.scrollLeft = input.scrollLeft;
    const v = value();
    const x = (k: string) => `<span class="x" data-clear="${k}" title="Remove">${icon.close(12)}</span>`;
    chips.innerHTML = `
      <button class="chip-btn${v.due ? ' set' : ''}" data-k="date">${v.due ? `<span class="d-${dateTone(v.due.date.slice(0, 10))}" style="display:inline-flex;gap:4px;align-items:center">${icon.calendar(14)}${esc(fmtDate(v.due.date))}${v.due.recurring ? icon.repeat(12) : ''}</span>${x('due')}` : `${icon.calendar(14)} Date`}</button>
      <button class="chip-btn${v.deadline ? ' set' : ''}" data-k="deadline">${icon.target(14)} ${v.deadline ? `<span class="d-${dateTone(v.deadline) === 'overdue' ? 'overdue' : 'later'}">${esc(fmtDate(v.deadline))}</span>${x('deadline')}` : 'Deadline'}</button>
      <button class="chip-btn${v.priority < 4 ? ' set' : ''}" data-k="priority"><span style="color:${priorityColor(v.priority)}">${icon.flag(14, v.priority < 4 ? 'currentColor' : 'none')}</span> ${v.priority < 4 ? `P${v.priority}${x('priority')}` : 'Priority'}</button>
      ${myBell(v.loc.space) ? `<button class="chip-btn${st.bell ? ' set' : ''}" data-k="bell" aria-pressed="${st.bell}" title="Remind me through Google Tasks">${icon.bell(14, st.bell ? 'currentColor' : 'none')} ${st.bell ? esc(remindLabel(v.loc.space, { due: v.due?.date ?? null, deadline: v.deadline, remindAt: null, slot: null }, S.user?.email) || 'Needs a date') : 'Remind me'}</button>` : ''}`;
    projBtn.innerHTML = locationLabel(v.loc.space, v.loc.projectId, v.loc.sectionId) + icon.chevron(14);
    drawWho(v.loc.space);
    submitBtn.disabled = !v.title.trim();
  };

  // Manual pick of a value: remove the matching parsed token from the text.
  const setManual = <K extends keyof Picked>(k: K, val: Picked[K], tokenType: TokenType) => {
    const tok = getParsed().tokens.find(t => t.type === tokenType);
    if (tok) input.value = (input.value.slice(0, tok.start) + input.value.slice(tok.end)).replace(/\s{2,}/g, ' ');
    st.manual[k] = val;
    draw();
    input.focus();
  };
  const clear = (k: 'due' | 'deadline' | 'priority') => {
    const type = ({ due: 'date', deadline: 'deadline', priority: 'priority' } as const)[k];
    const v = value();
    if (v.source(k, getParsed()[k === 'due' ? 'due' : k]) === 'parsed') st.skip.push(type);
    else if (k === 'priority') st.manual[k] = 4;
    else st.manual[k] = null;
    draw();
    input.focus();
  };

  chips.addEventListener('click', e => {
    const c = (e.target as Element).closest<HTMLElement>('[data-clear]');
    if (c) { e.stopPropagation(); return clear(c.dataset.clear as 'due' | 'deadline' | 'priority'); }
    const b = (e.target as Element).closest<HTMLElement>('[data-k]');
    if (!b) return;
    const v = value();
    if (b.dataset.k === 'date') datePicker(b, { value: v.due, onPick: due => setManual('due', due, 'date') });
    if (b.dataset.k === 'deadline') datePicker(b, { value: v.deadline, mode: 'deadline', onPick: d => setManual('deadline', d, 'deadline') });
    if (b.dataset.k === 'priority') priorityMenu(b, { value: v.priority, onPick: p => setManual('priority', p, 'priority') });
    if (b.dataset.k === 'bell') { st.bell = !st.bell; draw(); input.focus(); }
  });
  projBtn.onclick = () => projectPicker(projBtn, {
    current: value().loc,
    onPick: loc => {
      for (const type of ['project', 'section']) {
        const tok = getParsed().tokens.find(t => t.type === type);
        if (tok) { input.value = input.value.slice(0, tok.start) + input.value.slice(tok.end); st.parsed = parseQuickAdd(input.value, { projects, skip: st.skip }); }
      }
      st.manual.loc = loc;
      draw();
      input.focus();
    },
  });

  let force = false;
  const layer = openLayer(box, {
    onClose: () => {
      if (force || !input.value.trim()) return true;
      confirmDialog('Discard unsaved changes?', 'The task you were writing will be lost.', { ok: 'Discard' }).then(ok => { if (ok) { force = true; layer.close(); } else input.focus(); });
      return false;
    },
  });

  const submit = async () => {
    const v = value();
    if (!v.title.trim()) return;
    const body: NewTask = {
      space: v.loc.space, title: v.title, description: desc.value.trim(), projectId: v.loc.projectId, sectionId: v.loc.sectionId || null,
      priority: v.priority, due: v.due, deadline: v.deadline, ...(st.who && !whoPick.hidden ? { who: st.who } : {}), ...(st.bell && myBell(v.loc.space) ? { remind: [myBell(v.loc.space)!.email] } : {}), ...(def.parentId && v.loc.space === def.space ? { parentId: def.parentId } : {}),
    };
    input.value = ''; desc.value = ''; st.skip = []; st.manual = {}; st.who = ''; st.bell = false; whoSpace = '';
    draw();
    try {
      await addTask(body);
      const p = S.projects.find(x => x.space === body.space && x.id === body.projectId);
      toast(`Task added to ${p?.name || 'Inbox'}${S.spaces.length > 1 ? ' · ' + spaceOf(body.space)?.name : ''}`);
    } catch { /* toast shown by mutate */ }
  };

  input.addEventListener('input', draw);
  input.addEventListener('scroll', () => { back.scrollLeft = input.scrollLeft; });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); }
  });
  desc.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } });
  desc.addEventListener('input', () => { desc.style.height = 'auto'; desc.style.height = desc.scrollHeight + 'px'; });
  submitBtn.onclick = submit;
  box.querySelector<HTMLElement>('[data-k=cancel]')!.onclick = () => layer.close();
  draw();
  input.focus();
  return layer;
}
