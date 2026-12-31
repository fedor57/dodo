// The marks of goals: a check in a closed circle (progress), a star (result), stacks of them, and the line
// of a period with each mark where it happened. The line is laid out after a render, by its real width.
import { esc, doneMark } from './markup.ts';
import { icon } from './icons.ts';
import { occurrenceLabel, todayStr } from './core.ts';
import { addDays, fromYmd, MON_SHORT, ymd } from '../shared/dates.ts';
import type { GoalRecord, MarkCount, MarkKind } from '../shared/types.ts';

const SIZE = 24; // a circle and a star, px
const STEP = 13; // how much of an overlapped circle shows

export const star = (size = SIZE): string => `<span class="star-mark" style="--size:${size}px" role="img" aria-label="Result">${icon.starFull(size)}</span>`;
/** A result not reached yet. */
export const openStar = (size = SIZE): string => `<span class="star-mark open" style="--size:${size}px" role="img" aria-label="Not reached yet">${icon.star(size)}</span>`;
export const markIcon = (kind: MarkKind, size = SIZE): string => (kind === 'progress' ? doneMark(size) : kind === 'result' ? star(size) : '<span class="note-mark" role="img" aria-label="Note"></span>');

export const dayLabel = (date: string): string => {
  const d = fromYmd(date);
  return `${d.getDate()} ${MON_SHORT[d.getMonth()]}${date.slice(0, 4) === todayStr().slice(0, 4) ? '' : ` ${date.slice(0, 4)}`}`;
};

/** One, two, three, many: from four on the last circle has the number. */
function circles(n: number): string {
  if (!n) return '';
  const last = n > 3 ? `<span class="done-mark count${n > 99 ? ' long' : ''}" style="--size:${SIZE}px">${n}</span>` : doneMark(SIZE);
  return `<span class="stack">${doneMark(SIZE).repeat(Math.min(n, 3) - 1)}${last}</span>`;
}
function stars(n: number): string {
  if (!n) return '';
  return `<span class="stack stars">${star().repeat(Math.min(n, 3))}</span>${n > 3 ? `<span class="star-count">${n}</span>` : ''}`;
}
export const markWords = (c: MarkCount): string => [c.result && `${c.result} result${c.result > 1 ? 's' : ''}`, c.progress && `${c.progress} progress`].filter(Boolean).join(', ');

/** All marks of a goal before a period, as one stack. */
export const beforeStack = (b: MarkCount & { from: string | null; to: string | null }, href: string): string =>
  (b.progress + b.result ? `<a class="before" href="${href}" title="${esc(`${markWords(b)}: ${dayLabel(b.from!)}${b.from === b.to ? '' : ` – ${dayLabel(b.to!)}`}`)}">${circles(b.progress)}${stars(b.result)}</a>` : '');

// ---------- the line ----------
interface Line { from: string; to: string; marks: GoalRecord[]; href: (query: string) => string }
const lines = new Map<string, Line>(); // by element id

/** The place of a line; layoutLines draws it. */
export function markLine(id: string, line: Line): string {
  lines.set(id, line);
  return `<div class="gline" data-line="${esc(id)}"></div>`;
}

const days = (a: string, b: string): number => Math.round((fromYmd(b).getTime() - fromYmd(a).getTime()) / 864e5);
type Item = { x: number; w: number; html: (x: number) => string };

function draw(el: HTMLElement, l: Line): void {
  const W = el.clientWidth;
  if (!W) return; // folded: drawn when it opens
  const total = days(l.from, l.to) + 1, today = todayStr(), now = new Date();
  const dayPart = (now.getHours() * 60 + now.getMinutes()) / 1440;
  const place = (date: string, part: number) => Math.max(0, Math.min(1, (days(l.from, date) + part) / total)) * W;
  const tick = today < l.from ? 0 : today > l.to ? W : place(today, dayPart);
  const inside = (x: number, w: number) => Math.max(w / 2, Math.min(W - w / 2, x));
  const at = (r: GoalRecord) => Math.min(tick, place(r.date, r.time ? (Number(r.time.slice(0, 2)) * 60 + Number(r.time.slice(3))) / 1440 : .5));
  const tip = (r: GoalRecord) => esc(`${dayLabel(r.date)}: ${r.text}${r.by ? ` (${r.by})` : ''}${r.occurrence ? `, for ${occurrenceLabel(r.occurrence)}` : ''}`);
  const items: Item[] = [];

  const dots = l.marks.filter(r => r.kind === 'progress').map(r => ({ r, x: at(r) })).sort((a, b) => a.x - b.x);
  for (let i = 0; i < dots.length;) {
    const near = (w: number) => { let k = i; while (k < dots.length && dots[k]!.x < dots[i]!.x + w) k++; return dots.slice(i, k); };
    if (near(SIZE).length > 3) { // more than three would cover each other
      const width = SIZE + 2 * STEP, group = near(width + 4), a = group[0]!.r, b = group.at(-1)!.r;
      const x = (group[0]!.x + group.at(-1)!.x) / 2;
      const title = `${group.length} progress: ${dayLabel(a.date)}${a.date === b.date ? '' : ` – ${dayLabel(b.date)}`}`;
      items.push({ x, w: width, html: p => `<a class="gm" style="left:${p}px" href="${l.href(`from=${encodeURIComponent(a.id)}&to=${encodeURIComponent(b.id)}`)}" title="${esc(title)}">${circles(group.length)}</a>` });
      i += group.length;
    } else {
      const { r, x } = dots[i++]!;
      items.push({ x, w: SIZE, html: p => `<a class="gm" style="left:${p}px" href="${l.href(`at=${encodeURIComponent(r.id)}`)}" title="${tip(r)}">${doneMark(SIZE)}</a>` });
    }
  }
  // Stars are never hidden: they lie on top, and beside each other.
  const starred: Item[] = l.marks.filter(r => r.kind === 'result').map(r => ({ x: at(r), w: SIZE, html: p => `<a class="gm result" style="left:${p}px" href="${l.href(`at=${encodeURIComponent(r.id)}`)}" title="${tip(r)}">${star()}</a>` }));
  const all = [...items, ...starred].sort((a, b) => a.x - b.x);
  // Neighbours at one moment are drawn apart as far as is needed to see each; then pushed back in from the right.
  const gap = (a: Item, b: Item) => (starred.includes(a) || starred.includes(b) ? 16 : a.w > SIZE || b.w > SIZE ? (a.w + b.w) / 2 - 4 : STEP);
  all.forEach((m, i) => { m.x = inside(m.x, m.w); if (i) m.x = Math.max(m.x, all[i - 1]!.x + gap(all[i - 1]!, m)); });
  for (let i = all.length - 1; i >= 0; i--) all[i]!.x = Math.min(all[i]!.x, i === all.length - 1 ? W - all[i]!.w / 2 : all[i + 1]!.x - gap(all[i]!, all[i + 1]!));

  el.innerHTML = `<span class="past" style="width:${tick}px"></span>${tick < W ? `<span class="ahead" style="left:${tick}px"></span>` : ''}`
    + `${tick > 0 && tick < W ? `<span class="now" style="left:${tick}px" title="Today"></span>` : ''}${all.map(m => m.html(Math.max(0, m.x))).join('')}`;
}

/** Draw every line on the page (after a render, a resize, an unfolding). */
export function layoutLines(): void {
  const used = new Set<string>();
  for (const el of document.querySelectorAll<HTMLElement>('.gline')) {
    const id = el.dataset.line!, l = lines.get(id);
    used.add(id);
    if (l) draw(el, l);
  }
  for (const id of lines.keys()) if (!used.has(id)) lines.delete(id);
}
/** "2 – 28 Feb": the days of a period. */
export function rangeLabel(d: { from: string; to: string }): string {
  const a = fromYmd(d.from), b = fromYmd(d.to);
  if (a.getFullYear() === b.getFullYear() && a.getMonth() !== b.getMonth()) return `${a.getDate()} ${MON_SHORT[a.getMonth()]} – ${dayLabel(d.to)}`;
  return a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear() ? `${a.getDate()} – ${b.getDate()} ${MON_SHORT[b.getMonth()]}` : `${dayLabel(d.from)} – ${dayLabel(d.to)}`;
}
export const yesterday = (): string => ymd(addDays(fromYmd(todayStr()), -1));
