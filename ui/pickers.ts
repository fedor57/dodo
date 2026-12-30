// Overlays: modal stack, popovers, menus, toasts, confirm dialog, date / project / priority pickers.
import { S, treeOf, writable, spaceOf, multiSpace, todayStr, dateTone, fmtDate, openTasks, hooks, sectionOf } from './core.ts';
import { esc, hash, PRIORITY_NAMES, priorityColor } from './markup.ts';
import { icon } from './icons.ts';
import { parseDue, ymd, fromYmd, addDays, addMonths, startOfDay, WD_SHORT, MON_SHORT } from '../shared/dates.ts';
import type { Due, Ymd, Priority } from '../shared/types.ts';

// Return false to keep the layer open (veto).
export type OnClose = (reason?: string) => boolean | void;
export interface Layer {
  wrap: HTMLDivElement;
  el: HTMLElement;
  onClose: OnClose | null | undefined;
  closed: boolean;
  close: (reason?: string) => void;
}
/** Where a task goes: a project, optionally one of its sections. */
export interface Loc { space: string; projectId: string; sectionId: string | null }
export type MenuItem =
  | { label: string; icon?: string; right?: string; danger?: boolean; onClick: () => void }
  | { header: string }
  | '-';
export type ToastOptions = { error?: boolean; timeout?: number } & (
  | { action: string; onAction: () => void }
  | { action?: undefined; onAction?: undefined });

const root = () => document.getElementById('overlays')!;
const layers: Layer[] = [];
const isMobile = () => matchMedia('(max-width: 767px)').matches;

export function openLayer(el: HTMLElement, { onClose, backdrop = true, full = false }: { onClose?: OnClose | null; backdrop?: boolean; full?: boolean } = {}): Layer {
  const wrap = document.createElement('div');
  wrap.className = 'overlay' + (backdrop ? '' : ' clear') + (full ? ' full' : '');
  wrap.appendChild(el);
  const layer = { wrap, el, onClose, closed: false } as Layer; // close is set just below
  layer.close = (reason) => {
    if (layer.closed) return;
    if (layer.onClose && layer.onClose(reason) === false) return; // veto (e.g. unsaved draft)
    layer.closed = true;
    wrap.remove();
    layers.splice(layers.indexOf(layer), 1);
  };
  wrap.addEventListener('mousedown', e => { if (e.target === wrap) layer.close('outside'); });
  root().appendChild(wrap);
  layers.push(layer);
  return layer;
}

export const topLayer = () => layers[layers.length - 1];
/** Close what is open over a layer (popovers, forms); an add dialog with text in it stays. */
export function closeAbove(layer: Layer): void { for (const l of layers.slice(layers.indexOf(layer) + 1).reverse()) l.close('route'); }
export const hasLayers = () => layers.length > 0;
export function closeTop(reason = 'esc') { topLayer()?.close(reason); }
export function closeAll() { while (layers.length) { const l = topLayer(); l.onClose = null; l.close(); } }

// A popover anchored to an element. Returns the layer; content is an element.
export function popover(anchor: Element, content: HTMLElement, opts: { className?: string; onClose?: OnClose } = {}): Layer {
  const pop = document.createElement('div');
  pop.className = 'popover ' + (opts.className || '');
  pop.appendChild(content);
  const layer = openLayer(pop, { backdrop: false, onClose: opts.onClose });
  if (isMobile()) {
    pop.classList.add('sheet');
    layer.wrap.classList.remove('clear');
  } else {
    const r = anchor.getBoundingClientRect();
    const w = pop.offsetWidth, h = pop.offsetHeight;
    let left = Math.min(r.left, innerWidth - w - 8);
    let top = r.bottom + 4;
    if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 4);
    pop.style.left = Math.max(8, left) + 'px';
    pop.style.top = top + 'px';
  }
  return layer;
}

// T: the element the html starts with (callers know their own markup).
const el = <T extends HTMLElement = HTMLElement>(html: string): T => { const d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstElementChild as T; };
export { el };

// items: [{label, icon?, right?, danger?, onClick} | '-' | {header}]
export function menu(anchor: Element, items: MenuItem[]): Layer {
  const box = el('<div></div>');
  let layer: Layer;
  for (const it of items) {
    if (it === '-') { box.appendChild(el('<div class="menu-sep"></div>')); continue; }
    if ('header' in it) { box.appendChild(el(`<div class="menu-label">${esc(it.header)}</div>`)); continue; }
    const b = el<HTMLButtonElement>(`<button class="menu-item${it.danger ? ' danger' : ''}">${it.icon || ''}<span>${esc(it.label)}</span>${it.right ? `<span class="right">${it.right}</span>` : ''}</button>`);
    b.onclick = () => { layer.close('pick'); it.onClick(); };
    box.appendChild(b);
  }
  layer = popover(anchor, box);
  box.querySelector('button')?.focus();
  return layer;
}

// ---------- toast ----------
export function toast(message: string, { action, onAction, error = false, timeout = 5000 }: ToastOptions = {}): void {
  const t = el(`<div class="toast${error ? ' error' : ''}"><span class="grow">${esc(message)}</span></div>`);
  if (action) {
    const b = el(`<button>${esc(action)}</button>`);
    b.onclick = () => { t.remove(); onAction(); };
    t.appendChild(b);
  }
  const x = el(`<button aria-label="Close" style="color:var(--toast-text);opacity:.7">${icon.close(14)}</button>`);
  x.onclick = () => t.remove();
  t.appendChild(x);
  document.getElementById('toasts')!.appendChild(t);
  setTimeout(() => t.remove(), timeout);
}
hooks.toast = toast;

// ---------- confirm ----------
export function confirmDialog(title: string, text: string, { ok = 'Delete', danger = true }: { ok?: string; danger?: boolean } = {}): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    const box = el(`<div class="modal dialog"><h2>${esc(title)}</h2><div class="muted">${text}</div>
      <div class="dialog-foot"><button class="btn secondary" data-r="0">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-r="1">${esc(ok)}</button></div></div>`);
    let result = false;
    const layer = openLayer(box, { onClose: () => resolve(result) });
    box.querySelectorAll<HTMLElement>('[data-r]').forEach(b => { b.onclick = () => { result = b.dataset.r === '1'; layer.close(); }; });
    box.querySelector<HTMLElement>('[data-r="1"]')!.focus();
  });
}

// ---------- date picker ----------
// value: due object ({date, string, recurring}) or null; mode 'due' | 'deadline'.
// onPick(due|null) for 'due', onPick('YYYY-MM-DD'|null) for 'deadline' and 'past'.
export type DatePickerOptions =
  | { value: Due | null; mode?: 'due'; onPick: (due: Due | null) => void }
  | { value: Ymd | null; mode: 'deadline'; onPick: (date: Ymd | null) => void }
  /** a day that is not later than today */
  | { value: Ymd | null; mode: 'past'; onPick: (date: Ymd | null) => void };
export function datePicker(anchor: Element, { value, mode = 'due', onPick }: DatePickerOptions): Layer {
  const t = startOfDay(new Date());
  // Destructuring loses the tie between mode and value / onPick (see DatePickerOptions).
  const cur: Due | { date: Ymd; string?: undefined; recurring?: undefined } | null = mode !== 'due' ? (value ? { date: value as Ymd } : null) : value as Due | null;
  const selDate = cur?.date?.slice(0, 10) || null;
  const curTime = cur && cur.date.length > 10 ? cur.date.slice(11, 16) : '';
  const box = el('<div class="dp"></div>');
  const counts: Record<string, number> = {};
  for (const x of openTasks()) { const d = x.due?.date?.slice(0, 10); if (d) counts[d] = (counts[d] || 0) + 1; }

  const pick = (due: Due | null) => { layer.close('pick'); (onPick as (v: Due | Ymd | null) => void)(mode !== 'due' ? (due ? due.date.slice(0, 10) : null) : due); };
  const plain = (d: Date, time = curTime): Due => ({ date: ymd(d) + (time ? 'T' + time : ''), string: '', recurring: false });
  const weekend = t.getDay() === 0 || t.getDay() === 6 ? t : addDays(t, 6 - t.getDay());
  const nextMon = addDays(t, ((8 - t.getDay()) % 7) || 7);
  const opts = (mode === 'past' ? ([['Today', icon.calendar(16), 'var(--d-today)', t], ['Yesterday', icon.left(16), 'var(--text2)', addDays(t, -1)]] as [string, string, string, Date][]) : [
    ['Today', icon.calendar(16), 'var(--d-today)', t],
    ['Tomorrow', icon.sun(16), 'var(--d-tomorrow)', addDays(t, 1)],
    ['This weekend', icon.sofa(16), 'var(--d-week)', weekend],
    ['Next week', icon.arrowRight(16), 'var(--d-next)', nextMon],
  ] as [string, string, string, Date][]).filter(o => ymd(o[3]) !== selDate);

  box.innerHTML = `
    <input class="dp-text" placeholder="${mode === 'deadline' ? 'Type a deadline' : 'Type a date'}" value="${esc(cur ? (cur.recurring ? cur.string : fmtDate(cur.date)) : '')}">
    <div class="dp-preview hidden"></div>
    ${opts.map((o, i) => `<button class="menu-item" data-q="${i}"><span style="color:${o[2]}">${o[1]}</span><span>${o[0]}</span><span class="right">${WD_SHORT[o[3].getDay()]}${o[0] === 'Next week' ? ' ' + o[3].getDate() + ' ' + MON_SHORT[o[3].getMonth()] : ''}</span></button>`).join('')}
    ${cur && mode !== 'past' ? `<button class="menu-item" data-q="none"><span class="faint">${icon.ban(16)}</span><span>No ${mode === 'deadline' ? 'deadline' : 'date'}</span></button>` : ''}
    <div class="menu-sep"></div>
    <div class="cal"></div>
    ${mode === 'due' ? `<div class="dp-foot"><input type="time" value="${curTime}" title="Time"><button class="btn small outline" data-repeat>${icon.repeat(14)} Repeat</button></div>` : ''}`;

  const input = box.querySelector<HTMLInputElement>('.dp-text')!;
  const preview = box.querySelector<HTMLElement>('.dp-preview')!;
  const timeInput = box.querySelector<HTMLInputElement>('input[type=time]');
  const parsed = (): Due | null => {
    const d = parseDue(input.value, t);
    if (!d || mode !== 'past') return d;
    let day = d.date.slice(0, 10); // "10 feb", "sunday": the last one, not the next
    if (day > ymd(t)) day = /[a-z]/i.test(input.value) && !/\d/.test(input.value) ? ymd(addDays(fromYmd(day), -7)) : ymd(addMonths(fromYmd(day), -12, fromYmd(day).getDate()));
    return d.recurring || day > ymd(t) ? null : { ...d, date: day };
  };
  const onInput = () => {
    const d = parsed();
    preview.classList.toggle('hidden', !input.value.trim());
    preview.innerHTML = d ? `<span class="d-${dateTone(d.date)}">${icon.calendar(12)} ${esc(fmtDate(d.date))}${d.recurring ? ' ' + icon.repeat(11) + ' ' + esc(d.string) : ''}</span>` : 'No date recognized';
  };
  input.oninput = onInput;
  input.onkeydown = e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!input.value.trim()) return pick(null);
      const d = parsed();
      if (d && (mode === 'due' || !d.recurring)) pick(d.recurring || d.date.length > 10 ? d : { ...d, date: d.date + (timeInput?.value ? 'T' + timeInput.value : '') });
    }
  };
  box.querySelectorAll<HTMLElement>('[data-q]').forEach(b => {
    b.onclick = () => (b.dataset.q === 'none' ? pick(null) : pick(plain(opts[Number(b.dataset.q)][3], timeInput?.value || curTime)));
  });
  if (timeInput) timeInput.onchange = () => {
    const base = selDate ? fromYmd(selDate) : t;
    if (cur?.recurring) pick({ ...cur, date: ymd(base) + (timeInput.value ? 'T' + timeInput.value : '') });
    else pick(plain(base, timeInput.value));
  };
  box.querySelector('[data-repeat]')?.addEventListener('click', e => {
    const base = selDate ? fromYmd(selDate) : t;
    const wd = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][base.getDay()];
    const suffix = (n: number) => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
    const rules = [['every day', 'Every day'], [`every ${wd}`, `Every week on ${WD_SHORT[base.getDay()]}`], ['every workday', 'Every workday'],
      [`every ${suffix(base.getDate())}`, `Every month on the ${suffix(base.getDate())}`], [`every ${MON_SHORT[base.getMonth()]} ${base.getDate()}`, `Every year on ${base.getDate()} ${MON_SHORT[base.getMonth()]}`]];
    menu(e.currentTarget as Element, [
      ...rules.map(([str, label]) => ({ label, onClick: () => {
        const time = timeInput?.value;
        const d = parseDue(str + (time ? ' at ' + time : ''), base);
        if (d) pick(d);
      } })),
      '-', { label: 'Custom… (type it above)', onClick: () => { input.focus(); input.value = 'every '; onInput(); } },
    ]);
  });

  // Calendar: three months, Mon-first.
  const cal = box.querySelector<HTMLElement>('.cal')!;
  let month = selDate ? fromYmd(selDate) : t;
  month = new Date(month.getFullYear(), month.getMonth() - (mode === 'past' ? 1 : 0), 1);
  const drawCal = () => {
    let html = '';
    for (let k = 0; k < 2; k++) {
      const m = addMonths(month, k, 1);
      const first = (m.getDay() + 6) % 7;
      const days = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
      html += `<div class="cal-head"><span>${MON_SHORT[m.getMonth()]} ${m.getFullYear()}</span>${k === 0 ? `<button class="icon-btn" data-m="-1">${icon.left(14)}</button><button class="icon-btn" data-m="1">${icon.right(14)}</button>` : ''}</div>
        <div class="cal-grid">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(w => `<div class="wd">${w}</div>`).join('')}${'<div></div>'.repeat(first)}`;
      for (let d = 1; d <= days; d++) {
        const s = ymd(new Date(m.getFullYear(), m.getMonth(), d));
        const cls = [s < todayStr() && 'past', s === todayStr() && 'today', s === selDate && 'sel', counts[s] && 'has'].filter(Boolean).join(' ');
        html += `<button class="${cls}" data-d="${s}"${mode === 'past' && s > todayStr() ? ' disabled' : ''} title="${counts[s] ? counts[s] + ' task(s)' : ''}">${d}</button>`;
      }
      html += '</div>';
    }
    cal.innerHTML = html;
    cal.querySelectorAll<HTMLElement>('[data-m]').forEach(b => { b.onclick = () => { month = addMonths(month, +b.dataset.m!, 1); drawCal(); }; });
    cal.querySelectorAll<HTMLElement>('[data-d]').forEach(b => {
      b.onclick = () => cur?.recurring && mode === 'due'
        ? pick({ ...cur, date: b.dataset.d + (curTime ? 'T' + curTime : '') }) // move this occurrence, keep the rule
        : pick(plain(fromYmd(b.dataset.d!), timeInput?.value || curTime));
    });
  };
  drawCal();
  const layer = popover(anchor, box, { className: 'dp' });
  if (!isMobile()) input.focus();
  input.select();
  return layer;
}

// ---------- project picker ----------
// onPick({space, projectId, sectionId}); current = {space, projectId, sectionId}
// current: a task or a Loc (projectId may be missing: a Space without an Inbox).
export function projectPicker(anchor: Element, { current, onPick, spaces = null, sections = true }: {
  current?: { space: string; projectId?: string; sectionId?: string | null } | null;
  onPick: (loc: Loc) => void;
  spaces?: string[] | null;
  sections?: boolean;
}): Layer {
  interface Row extends Loc { label: string; depth: number; color?: string; inbox?: boolean; section?: boolean }
  const box = el(`<div class="pp"><input placeholder="Type a project name"><div class="list"></div></div>`);
  const input = box.querySelector('input')!;
  const list = box.querySelector<HTMLElement>('.list')!;
  let items: Row[] = [], kbd = 0;
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    items = [];
    let html = '';
    for (const sp of S.spaces.filter(s => writable(s.id) && (!spaces || spaces.includes(s.id)))) {
      const rows: Row[] = [];
      for (const { p, depth } of treeOf(sp.id)) {
        const secs = sections ? S.sections.filter(x => x.space === sp.id && x.projectId === p.id).sort((a, b) => a.order - b.order) : [];
        if (!q || p.name.toLowerCase().includes(q)) rows.push({ space: sp.id, projectId: p.id, sectionId: null, label: p.name, color: p.color, inbox: p.inbox, depth });
        for (const x of secs) if (!q || x.name.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)) rows.push({ space: sp.id, projectId: p.id, sectionId: x.id, label: x.name, depth: depth + 1, section: true });
      }
      if (!rows.length) continue;
      if (multiSpace()) html += `<div class="space-label">${esc(sp.name)}</div>`;
      for (const r of rows) {
        const on = current && current.space === r.space && current.projectId === r.projectId && (current.sectionId || null) === r.sectionId;
        html += `<button class="menu-item${items.length === kbd ? ' kbd' : ''}" data-i="${items.length}" style="--indent:${r.depth * 16}px">
          ${r.section ? `<span class="faint">${icon.section(14)}</span>` : r.inbox ? `<span class="faint">${icon.inbox(16)}</span>` : hash(r.color)}
          <span>${esc(r.label)}</span>${on ? `<span class="right" style="color:var(--accent)">${icon.check(14)}</span>` : ''}</button>`;
        items.push(r);
      }
    }
    list.innerHTML = html || '<div class="menu-label">No projects found</div>';
    list.querySelectorAll<HTMLElement>('[data-i]').forEach(b => { b.onclick = () => choose(items[Number(b.dataset.i)]); });
  };
  const choose = (r: Row) => { layer.close('pick'); onPick({ space: r.space, projectId: r.projectId, sectionId: r.sectionId }); };
  input.oninput = () => { kbd = 0; draw(); };
  input.onkeydown = e => {
    if (e.key === 'ArrowDown') { kbd = Math.min(items.length - 1, kbd + 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { kbd = Math.max(0, kbd - 1); draw(); e.preventDefault(); }
    else if (e.key === 'Enter' && items[kbd]) { e.preventDefault(); choose(items[kbd]); }
    list.querySelector('.kbd')?.scrollIntoView({ block: 'nearest' });
  };
  draw();
  const layer = popover(anchor, box, { className: 'pp' });
  if (!isMobile()) input.focus();
  return layer;
}

export function priorityMenu(anchor: Element, { value, onPick }: { value: number; onPick: (p: Priority) => void }): Layer {
  return menu(anchor, ([1, 2, 3, 4] as Priority[]).map(p => ({
    label: PRIORITY_NAMES[p],
    icon: `<span style="color:${priorityColor(p)}">${icon.flag(16, p < 4 ? 'currentColor' : 'none')}</span>`,
    right: p === value ? icon.check(14) : '',
    onClick: () => onPick(p),
  })));
}

// Label for a project/section location.
export function locationLabel(space: string, projectId: string | undefined, sectionId: string | null | undefined): string {
  const p = S.projects.find(x => x.space === space && x.id === projectId);
  if (!p) return '';
  const sec = sectionId && sectionOf(space, sectionId);
  return `${p.inbox ? icon.inbox(14) : hash(p.color, 14)} ${esc(p.name)}${sec ? ' / ' + esc(sec.name) : ''}${multiSpace() ? ` <span class="faint">· ${esc(spaceOf(space)?.name)}</span>` : ''}`;
}
