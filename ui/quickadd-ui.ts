// The add dialog, with two tabs. Task: one text field with live EN/RU parsing, highlighted tokens and
// chips. Secretary: free text that becomes a request. It stays open for the next one; what was added
// is listed at the bottom with links, and requests show there how they are doing.
import { S, writable, homeSpace, inboxOf, fmtDate, dateTone, spaceOf, remindable, remindLabel, multiSpace, afterRender, enc, rerender } from './core.ts';
import { esc, priorityColor } from './markup.ts';
import { icon } from './icons.ts';
import { parseQuickAdd } from '../shared/quickadd.ts';
import { openLayer, el, datePicker, priorityMenu, projectPicker, confirmDialog, toast, locationLabel } from './pickers.ts';
import { addTask } from './actions.ts';
import { loadAssistant } from './settings.ts';
import { requestSpaces, sendRequest, issueKey, shortStatus } from './secretary.ts';
import type { Layer, Loc } from './pickers.ts';
import { goalSpacesOf } from './goal-edit.ts';
import { refTo } from '../shared/ids.ts';
import type { NewTask } from './actions.ts';
import type { Due, Ymd } from '../shared/types.ts';
import type { QuickAdd, TokenType } from '../shared/quickadd.ts';

export interface QuickAddDefaults { space?: string; projectId?: string; sectionId?: string; parentId?: string; date?: string; tab?: Tab; text?: string; /** link the task to this goal of `space` */ goal?: { id: string; title: string }; /** the Space chosen for a request, when no other is given */ tellSpace?: string | undefined }
type Tab = 'task' | 'secretary';
/** One thing added in this dialog, as listed at its bottom. */
interface Added { title: string; where: string; state: 'sending' | 'ok' | 'failed'; href?: string; request?: string; error?: string; restore: () => void }
const TAB_KEY = 'dodo-add-tab', SPACE_KEY = 'dodo-secretary-space';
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

  const targets = requestSpaces();
  let tab: Tab = targets.length ? defaults.tab || (localStorage.getItem(TAB_KEY) === 'secretary' ? 'secretary' : 'task') : 'task';
  const remembered = localStorage.getItem(SPACE_KEY);
  const tellSpace = (targets.find(s => s.id === defaults.space) || targets.find(s => s.id === defaults.tellSpace) || targets.find(s => s.id === remembered) || targets.find(s => s.id === space) || targets[0])?.id;

  const box = el(`<div class="modal add"><div class="qa-tabs">${targets.length
      ? `<div role="tablist" class="tabs"><button role="tab" data-tab="task">Task</button><button role="tab" data-tab="secretary">Secretary</button></div>`
      : '<b>Add task</b>'}<span class="grow"></span><button class="icon-btn" data-k="close" aria-label="Close">${icon.close(18)}</button></div>
    <div data-pane="task"><div class="qa">
      <div class="qa-field"><div class="backdrop"></div><input placeholder="Task name" autocomplete="off" spellcheck="true" enterkeyhint="send"></div>
      <textarea class="qa-desc" rows="1" placeholder="Description"></textarea>
      <div class="qa-chips"></div></div>
    <div class="qa-foot"><button class="proj-btn" data-k="project"></button><select class="who-pick" data-k="who" aria-label="Who" hidden></select><span class="grow"></span>
      <button class="btn primary" data-k="submit" disabled>Add task</button></div></div>
    <div data-pane="secretary"><div class="qa"><textarea class="qa-tell" rows="4" placeholder="Anything that isn't a ready task: notes, plans, a forwarded letter"></textarea></div>
      <p class="qa-note" data-k="tell-note"></p>
      <div class="qa-foot"><select class="plain" data-k="tell-space" aria-label="Where its tasks go"${targets.length > 1 ? '' : ' hidden'}>${targets.map(s => `<option value="${esc(s.id)}"${s.id === tellSpace ? ' selected' : ''}>${esc(s.name)} (${s.members.length > 1 ? 'shared' : 'only you'})</option>`).join('')}</select><span class="grow"></span>
      <button class="btn primary" data-k="send" disabled>Send</button></div></div>
    <div class="qa-log" aria-live="polite"></div></div>`);
  const tell = box.querySelector<HTMLTextAreaElement>('.qa-tell')!;
  const tellPick = box.querySelector<HTMLSelectElement>('[data-k=tell-space]')!;
  const sendBtn = box.querySelector<HTMLButtonElement>('[data-k=send]')!;
  const log = box.querySelector<HTMLElement>('.qa-log')!;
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

  // ---------- tabs: what is typed moves along ----------
  const showTab = () => {
    box.querySelectorAll<HTMLElement>('[data-pane]').forEach(p => { p.hidden = p.dataset.pane !== tab; });
    box.querySelectorAll<HTMLElement>('[data-tab]').forEach(b => { b.setAttribute('aria-selected', String(b.dataset.tab === tab)); });
  };
  const focusField = () => (tab === 'task' ? input : tell).focus();
  // Whose eyes, and when: a request is private, its tasks are seen by everyone in the Space.
  const tellNote = box.querySelector<HTMLElement>('[data-k=tell-note]')!;
  const drawTell = () => {
    sendBtn.disabled = !tell.value.trim();
    const sp = targets.find(s => s.id === tellPick.value), on = S.assistant?.connected;
    tellNote.textContent = [on ? 'Your Claude starts at once.' : on === false ? 'It waits until you ask your assistant to process your dodo requests.' : '',
      sp && sp.members.length > 1 ? `Only you see the request in dodo; its tasks go to ${sp.name}, for everyone there.` : ''].filter(Boolean).join(' ');
  };
  if (targets.length && !S.assistant) void loadAssistant().then(drawTell);
  const switchTab = (to: Tab) => {
    if (to !== tab) {
      if (to === 'secretary') {
        const text = [input.value, desc.value].filter(x => x.trim()).join('\n');
        tell.value = [text, tell.value].filter(Boolean).join('\n');
        input.value = ''; desc.value = '';
      } else {
        const [first = '', ...rest] = tell.value.trim().split('\n');
        input.value = first; desc.value = rest.join('\n').trim();
        tell.value = '';
      }
      tab = to;
      localStorage.setItem(TAB_KEY, tab);
      draw(); drawTell(); showTab();
    }
    focusField();
  };
  box.querySelectorAll<HTMLElement>('[data-tab]').forEach(b => { b.onclick = () => switchTab(b.dataset.tab as Tab); });

  // ---------- what was added ----------
  const added: Added[] = [];
  const drawLog = () => {
    const html = added.slice(0, 6).map((a, i) => {
      const issue = a.request ? S.issues.find(x => issueKey(x) === a.request) || S.done.find(x => issueKey(x) === a.request) : undefined;
      const status = a.state === 'sending' ? 'Sending…' : a.state === 'failed' ? '' : a.request ? (issue ? shortStatus(issue) : 'Sent') : a.where;
      return `<div class="qa-added${a.state === 'failed' ? ' failed' : ''}">${a.href ? `<a href="${esc(a.href)}">${esc(a.title)}</a>` : `<span class="name">${esc(a.title)}</span>`}
        ${a.state === 'failed' ? `<span class="why">${a.request === undefined && a.where ? 'Not added' : 'Not sent'}: ${esc(a.error)}</span><button class="link" data-restore="${i}">Edit</button>` : `<span class="faint">${esc(status)}</span>`}</div>`;
    }).join('');
    if (log.innerHTML !== html) log.innerHTML = html;
  };
  afterRender.add(drawLog);
  const add = (a: Added) => { added.unshift(a); drawLog(); return a; };
  log.addEventListener('click', e => {
    const back = (e.target as Element).closest<HTMLElement>('[data-restore]');
    if (back) { const [a] = added.splice(Number(back.dataset.restore), 1); a?.restore(); return drawLog(); }
    const link = (e.target as Element).closest('a');
    if (!link) return;
    e.preventDefault();
    leaveTo = link.getAttribute('href');
    layer.close();
  });

  let force = false;
  let leaveTo: string | null = null; // a link in the list: go there once closed
  const layer = openLayer(box, {
    onClose: reason => {
      if (!force && (input.value.trim() || tell.value.trim())) {
        if (reason === 'route') return false; // Back closed what was under it: the text stays
        confirmDialog('Discard unsaved changes?', 'What you were writing will be lost.', { ok: 'Discard' }).then(ok => { if (ok) { force = true; layer.close(); } else { leaveTo = null; focusField(); } });
        return false;
      }
      afterRender.delete(drawLog);
      S.watching.clear();
      const to = leaveTo;
      if (to) setTimeout(() => { if (location.hash === to) dispatchEvent(new HashChangeEvent('hashchange')); else location.hash = to; });
      return true;
    },
  });

  // ---------- secretary ----------
  // Put a text that could not be sent back in the form (above anything typed since).
  const restoreTell = (text: string, sp: string) => {
    switchTab('secretary');
    tell.value = [text, tell.value].filter(x => x.trim()).join('\n\n');
    tellPick.value = sp;
    drawTell();
  };
  const send = async () => {
    const text = tell.value.trim(), sp = tellPick.value;
    if (!text) return;
    tell.value = ''; // at once: a second press has nothing to send
    drawTell();
    tell.focus();
    localStorage.setItem(SPACE_KEY, sp);
    const a = add({ title: text.split('\n')[0]!.slice(0, 80), where: '', state: 'sending', restore: () => restoreTell(text, sp) });
    try {
      const issue = await sendRequest(sp, text);
      a.state = 'ok'; a.request = issueKey(issue); a.href = `#/secretary?open=${enc(a.request)}`;
      if (!layer.closed) S.watching.add(a.request);
      rerender();
    } catch (e) {
      a.state = 'failed'; a.error = (e as Error).message;
      if (layer.closed) toast(`Not sent: ${a.error}`, { error: true, timeout: 20000, action: 'Edit', onAction: () => { openQuickAdd({ tab: 'secretary', space: sp, text }); } });
      else drawLog();
    }
  };
  tell.addEventListener('input', drawTell);
  tellPick.addEventListener('change', drawTell);
  tell.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } });
  sendBtn.onclick = send;

  const submit = async () => {
    const v = value();
    if (!v.title.trim()) return;
    const body: NewTask = {
      space: v.loc.space, title: v.title, description: desc.value.trim(), projectId: v.loc.projectId, sectionId: v.loc.sectionId || null,
      priority: v.priority, due: v.due, deadline: v.deadline, ...(st.who && !whoPick.hidden ? { who: st.who } : {}), ...(st.bell && myBell(v.loc.space) ? { remind: [myBell(v.loc.space)!.email] } : {}), ...(def.parentId && v.loc.space === def.space ? { parentId: def.parentId } : {}),
      ...(defaults.goal && goalSpacesOf(v.loc.space).some(s => s.id === def.space) ? { goal: refTo(v.loc.space, def.space, defaults.goal.id) } : {}), // a goal of a shared Space links only to its own tasks
    };
    const text = input.value, notes = desc.value;
    const kept = { skip: st.skip, manual: st.manual, who: st.who, bell: st.bell };
    input.value = ''; desc.value = ''; st.skip = []; st.manual = {}; st.who = ''; st.bell = false; whoSpace = '';
    draw();
    input.focus();
    const p = S.projects.find(x => x.space === body.space && x.id === body.projectId);
    const a = add({
      title: v.title, where: `${p?.name || 'Inbox'}${multiSpace() ? ' · ' + spaceOf(body.space)?.name : ''}`, state: 'sending',
      restore: () => {
        switchTab('task');
        if (!input.value.trim()) { Object.assign(st, kept); whoSpace = ''; }
        input.value = [text, input.value].filter(x => x.trim()).join(' ');
        desc.value = [notes, desc.value].filter(x => x.trim()).join('\n');
        draw();
      },
    });
    try {
      const t = await addTask(body, { silent: true });
      a.state = 'ok'; a.href = `#/task/${enc(body.space)}/${t.id.split('/').map(enc).join('/')}`;
      drawLog();
    } catch (e) {
      a.state = 'failed'; a.error = (e as Error).message;
      if (layer.closed) toast(`Not added: ${a.error}`, { error: true, timeout: 20000, action: 'Edit', onAction: () => { openQuickAdd({ ...defaults, tab: 'task', text: [text, notes].filter(Boolean).join('\n') }); } });
      else drawLog();
    }
  };

  input.addEventListener('input', draw);
  input.addEventListener('scroll', () => { back.scrollLeft = input.scrollLeft; });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); }
  });
  desc.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } });
  desc.addEventListener('input', () => { desc.style.height = 'auto'; desc.style.height = desc.scrollHeight + 'px'; });
  submitBtn.onclick = submit;
  box.querySelector<HTMLElement>('[data-k=close]')!.onclick = () => layer.close();
  if (defaults.text) {
    const [first = '', ...rest] = defaults.text.split('\n');
    if (tab === 'secretary') tell.value = defaults.text; else { input.value = first; desc.value = rest.join('\n'); }
  }
  draw(); drawTell(); showTab();
  focusField();
  return layer;
}
