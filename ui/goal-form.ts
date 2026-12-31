// The form of a goal's record, laid out as the record it becomes: the mark, what happened, the button; the
// kinds and the date under it. It opens behind a link in the open goal, for a new record or in the
// place of one; its state lives here, so a render does not lose what is typed. A result is asked how it was met.
// In the list of results it asks instead whether the result is reached: one named in advance is not, and has no date.
import { enc, rerender, todayStr } from './core.ts';
import { api, mutate } from './api.ts';
import { esc } from './markup.ts';
import { datePicker, toast } from './pickers.ts';
import { dayLabel, markIcon, openStar, yesterday } from './goal-marks.ts';
import { refTo } from '../shared/ids.ts';
import type { GoalDetail, GoalRecord, MarkFields, MarkKind, Ymd } from '../shared/types.ts';

export type FormPlace = 'open' | 'edit';
/** date null: a result not reached yet */
export type FormRecord = Pick<GoalRecord, 'id' | 'kind' | 'text' | 'task' | 'event'> & { date: Ymd | null; time?: string | null };
interface Form {
  key: string; space: string; goal: string;
  kind: MarkKind; text: string;
  /** a day; null: now */
  at: string | null;
  /** the record being edited */
  record?: FormRecord | undefined;
  /** in the list of results: is it reached? undefined: elsewhere */
  reached?: boolean | undefined;
  /** a task's record that is to stand as a result: its id */
  raise?: string | undefined;
  busy: boolean;
  onDone: (g: GoalDetail | null) => void;
}
const forms = new Map<FormPlace, Form>();

export const formGoal = (place: FormPlace): string | undefined => forms.get(place)?.key;
export const stopForm = (place: FormPlace): void => { forms.delete(place); };
export function startForm(place: FormPlace, f: { key: string; space: string; goal: string; at?: string | null; record?: FormRecord; reached?: boolean; raise?: string; text?: string; onDone: (g: GoalDetail | null) => void }): void {
  const r = f.record;
  forms.set(place, { ...f, kind: f.raise || f.reached !== undefined ? 'result' : r?.kind ?? 'progress', text: f.raise ? f.text ?? '' : r?.text ?? '', at: r?.date ?? f.at ?? null, busy: false });
}

const marksUrl = (f: { space: string; goal: string }) => `/api/goals/${enc(f.space)}/${enc(f.goal)}/marks`;
export const mark = (space: string, goal: string, method: 'POST' | 'PATCH' | 'DELETE', body: MarkFields & { record?: string; raise?: string }): Promise<GoalDetail> =>
  mutate(null, () => api<GoalDetail>(method, marksUrl({ space, goal }), body));

export function formHtml(place: FormPlace): string {
  const f = forms.get(place);
  if (!f) return '';
  const day = !f.at || f.at === todayStr() ? 'Today' : f.at === yesterday() ? 'Yesterday' : dayLabel(f.at);
  const open = f.reached === false, ask = open ? 'What do you aim for?' : f.kind === 'result' ? 'How was it met?' : 'What happened?';
  const date = `<button class="quiet-link" data-mark="date">${esc(day)}</button>`;
  const reached = (is: boolean, label: string) => `<button class="quiet-link${f.reached === is ? ' on' : ''}" aria-pressed="${f.reached === is}" data-mark="${is ? 'reached' : 'not-yet'}">${label}</button>`;
  const kind = (k: MarkKind, label: string) => `<button class="quiet-link${f.kind === k ? ' on' : ''}" aria-pressed="${f.kind === k}" data-mark="${k}">${label}</button>`;
  return `<div class="mark-form" data-place="${place}"><span class="mf-mark">${open ? openStar() : markIcon(f.kind)}</span>
    <div class="mf-main"><div class="mf-row"><input id="mark-${place}" value="${esc(f.text)}" placeholder="${ask}" aria-label="${ask}" autocomplete="off" enterkeyhint="done">
      <button class="btn primary" data-mark="save"${f.busy ? ' disabled' : ''}>${f.record ? 'Save' : 'Add'}</button></div>
    <div class="mf-links">${f.raise ? '' : f.reached !== undefined ? `${reached(false, 'Not yet')}${reached(true, 'Reached')}${open ? '' : date}` : `${kind('progress', 'Progress')}${kind('result', 'Result')}${kind('note', 'Note')}${date}`}
      <span class="grow"></span><button class="quiet-link" data-mark="cancel">Cancel</button>${f.record ? '<button class="quiet-link danger" data-mark="delete">Delete</button>' : ''}</div></div></div>`;
}

const redraw = (place: FormPlace): void => {
  const el = document.querySelector<HTMLElement>(`.mark-form[data-place=${place}]`);
  if (!el) { rerender(); return; }
  el.outerHTML = formHtml(place);
};
const focus = (place: FormPlace): void => { const i = document.querySelector<HTMLInputElement>(`#mark-${place}`); i?.focus(); i?.setSelectionRange(i.value.length, i.value.length); };

async function save(place: FormPlace, f: Form): Promise<void> {
  const text = f.text.trim();
  if (!text || (f.raise && text.endsWith(':'))) { focus(place); return; } // a star comes with its words
  if (f.busy) return;
  f.busy = true;
  redraw(place);
  try {
    // undefined: a record's date stays; a new one gets the time too
    const at = f.reached === false ? null : f.record ? (f.at !== f.record.date || !f.at ? f.at ?? 'now' : undefined) : f.at && f.at !== todayStr() ? f.at : undefined;
    const g = await mark(f.space, f.goal, f.record ? 'PATCH' : 'POST', { kind: f.kind, text, ...(f.raise ? { raise: f.raise } : {}), ...(at !== undefined ? { at } : {}), ...(f.record ? { record: f.record.id } : {}) });
    if (forms.get(place) === f) forms.delete(place);
    f.onDone(g);
    rerender();
  } catch { f.busy = false; redraw(place); }
}

async function remove(place: FormPlace, f: Form): Promise<void> {
  const r = f.record!;
  try {
    const g = await mark(f.space, f.goal, 'DELETE', { record: r.id });
    if (forms.get(place) === f) forms.delete(place);
    f.onDone(g);
    rerender();
    toast('Record deleted', { action: 'Undo', onAction: () => {
      const at = r.date && r.date + (r.time ? ` ${r.time}` : ''), from = at ? r.task ?? r.event : undefined;
      mark(f.space, f.goal, 'POST', { kind: r.kind, text: r.text, ...(from ? { raise: `${at!.replace(' ', 'T')}~${refTo(f.space, from.space ?? f.space, from.id)}` } : { at }) }).catch(() => {});
    } });
  } catch { /* mutate has shown it */ }
}

document.addEventListener('click', e => {
  const b = (e.target as Element).closest<HTMLElement>('.mark-form [data-mark]');
  if (!b) return;
  const place = b.closest<HTMLElement>('.mark-form')!.dataset.place as FormPlace, f = forms.get(place);
  if (!f) return;
  switch (b.dataset.mark) {
    case 'save': void save(place, f); return;
    case 'cancel': forms.delete(place); f.onDone(null); rerender(); return;
    case 'delete': void remove(place, f); return;
    case 'reached': case 'not-yet': f.reached = b.dataset.mark === 'reached'; redraw(place); focus(place); return;
    case 'date': datePicker(b, { value: f.at ?? todayStr(), mode: 'past', onPick: d => { f.at = d === todayStr() ? null : d; redraw(place); focus(place); } }); return;
    default: {
      f.kind = b.dataset.mark as MarkKind;
      redraw(place);
      focus(place);
    }
  }
});
const formOf = (t: EventTarget | null): [FormPlace, Form] | null => {
  const id = (t as HTMLElement | null)?.id ?? '';
  const place = (['open', 'edit'] as const).find(p => id === `mark-${p}`), f = place && forms.get(place);
  return place && f ? [place, f] : null;
};
document.addEventListener('input', e => { const x = formOf(e.target); if (x) x[1].text = (e.target as HTMLInputElement).value; });
document.addEventListener('keydown', e => {
  const x = formOf(e.target);
  if (x && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void save(...x); }
});
