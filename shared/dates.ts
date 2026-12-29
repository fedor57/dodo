// Date helpers, natural-language date parsing (English + Russian) and
// recurrence. Shared by the browser UI and the Node server.
import type { Due } from './types.ts';

export const pad = (n: number): string => String(n).padStart(2, '0');
export const ymd = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const fromYmd = (s: string): Date => { const [y, m, d] = s.slice(0, 10).split('-').map(Number) as [number, number, number]; return new Date(y, m - 1, d); };
export const addDays = (d: Date, n: number): Date => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const addMonths = (d: Date, n: number, dom: number = d.getDate()): Date => {
  const x = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate();
  x.setDate(Math.min(dom, last));
  return x;
};
export const startOfDay = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const todayYmd = (): string => ymd(new Date());

// ---- vocabulary ----
const WD = [ // index = JS getDay()
  ['sun', 'sunday', 'вс', 'вск', 'воскресенье', 'воскресенья', 'воскресеньям'],
  ['mon', 'monday', 'пн', 'пон', 'понедельник', 'понедельника', 'понедельникам'],
  ['tue', 'tues', 'tuesday', 'вт', 'вторник', 'вторника', 'вторникам'],
  ['wed', 'wednesday', 'ср', 'среда', 'среду', 'среды', 'средам'],
  ['thu', 'thur', 'thurs', 'thursday', 'чт', 'четверг', 'четверга', 'четвергам'],
  ['fri', 'friday', 'пт', 'пятница', 'пятницу', 'пятницы', 'пятницам'],
  ['sat', 'saturday', 'сб', 'суббота', 'субботу', 'субботы', 'субботам'],
];
const MON = [
  ['jan', 'january', 'янв', 'январь', 'января'],
  ['feb', 'february', 'фев', 'февраль', 'февраля'],
  ['mar', 'march', 'мар', 'март', 'марта'],
  ['apr', 'april', 'апр', 'апрель', 'апреля'],
  ['may', 'май', 'мая'],
  ['jun', 'june', 'июн', 'июнь', 'июня'],
  ['jul', 'july', 'июл', 'июль', 'июля'],
  ['aug', 'august', 'авг', 'август', 'августа'],
  ['sep', 'sept', 'september', 'сен', 'сент', 'сентябрь', 'сентября'],
  ['oct', 'october', 'окт', 'октябрь', 'октября'],
  ['nov', 'november', 'ноя', 'нояб', 'ноябрь', 'ноября'],
  ['dec', 'december', 'дек', 'декабрь', 'декабря'],
];
const wdIndex = (w: string): number => WD.findIndex(a => a.includes(w.toLowerCase().replace(/\.$/, '')));
const monIndex = (w: string): number => MON.findIndex(a => a.includes(w.toLowerCase().replace(/\.$/, '')));
const alt = (arr: string[][]): string => arr.flat().sort((a, b) => b.length - a.length).join('|');
const WD_RE = alt(WD);
const MON_RE = alt(MON);

const B = '(?<=^|[\\s,(])'; // left boundary (works for Cyrillic)
const E = '(?=$|[\\s,.!?)])'; // right boundary
const TIME_RE = '(?:\\s+(?:at|в|@)\\s*(\\d{1,2})(?::(\\d{2}))?(?:\\s*(am|pm))?|\\s+(\\d{1,2}):(\\d{2}))?';

// Single-date phrases. Each: regex source (without boundaries) + resolver.
type Resolver = (m: RegExpExecArray, today: Date) => Date;
const DATE_RULES: [string, Resolver][] = [
  [`(?:today|tod|сегодня|сег)`, (m, t) => t],
  [`(?:tomorrow|tom|tmr|завтра)`, (m, t) => addDays(t, 1)],
  [`(?:послезавтра|day after tomorrow)`, (m, t) => addDays(t, 2)],
  [`(?:next week|след(?:\\.|ующая)? неделя|на следующей неделе|через неделю)`, (m, t) => addDays(t, ((8 - t.getDay()) % 7) || 7)],
  [`(?:next month|в следующем месяце|через месяц)`, (m, t) => addMonths(t, 1)],
  [`(?:this weekend|weekend|на выходных|выходные)`, (m, t) => addDays(t, (6 - t.getDay() + 7) % 7)],
  [`(?:in|через)\\s+(\\d+)\\s*(?:days?|d|дн(?:я|ей|ь)?|д)`, (m, t) => addDays(t, +m[1])],
  [`(?:in|через)\\s+(\\d+)\\s*(?:weeks?|w|недел[юиь]|нед)`, (m, t) => addDays(t, 7 * Number(m[1]))],
  [`(?:in|через)\\s+(\\d+)\\s*(?:months?|месяц(?:а|ев)?|мес)`, (m, t) => addMonths(t, +m[1])],
  [`(\\d{4})-(\\d{2})-(\\d{2})`, m => new Date(+m[1]!, +m[2]! - 1, +m[3]!)],
  [`(\\d{1,2})[./](\\d{1,2})(?:[./](\\d{2,4}))?`, (m, t) => dm(t, +m[1]!, +m[2]! - 1, m[3])],
  [`(\\d{1,2})\\s*(${MON_RE})\\.?(?:\\s+(\\d{4}))?`, (m, t) => dm(t, +m[1]!, monIndex(m[2]!), m[3])],
  [`(${MON_RE})\\.?\\s+(\\d{1,2})(?:,?\\s+(\\d{4}))?`, (m, t) => dm(t, +m[2]!, monIndex(m[1]!), m[3])],
  [`(?:(next|след(?:ующий|ующую|ующее)?)\\s+|(?:on|в|во)\\s+)?(${WD_RE})`, (m, t) => {
    const wd = wdIndex(m[2]!);
    let diff = (wd - t.getDay() + 7) % 7;
    if (m[1] && diff === 0) diff = 7; // "fri" on a Friday = today; "next fri" = in a week
    return addDays(t, diff);
  }],
];

function dm(today: Date, d: number, mon: number, y: string | undefined): Date {
  let year = y ? (+y < 100 ? 2000 + +y : +y) : today.getFullYear();
  let x = new Date(year, mon, d);
  if (!y && x < startOfDay(today)) x = new Date(year + 1, mon, d);
  return x;
}

function timeFrom(m: RegExpExecArray, i: number): string | null {
  let hs = m[i], ms = m[i + 1];
  const ap = m[i + 2];
  if (hs === undefined) { hs = m[i + 3]; ms = m[i + 4]; }
  if (hs === undefined) return null;
  let h = +hs;
  const mi = +(ms || 0);
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  if (h > 23 || mi > 59) return null;
  return `${pad(h)}:${pad(mi)}`;
}

// Recurrence phrases ("every ...", "каждый ...").
const EVERY = '(?:every!?|each|каждый|каждую|каждое|каждые|каждого|ежедневно|еженедельно|ежемесячно|ежегодно|daily|weekly|monthly|yearly|по будням)';
const RECUR_RE = new RegExp(`${B}(${EVERY}(?:\\s+(?:other|\\d+(?:st|nd|rd|th)?|${WD_RE}|${MON_RE}|day|days|week|weeks|month|months|year|years|workday|weekday|день|дня|дней|неделю|недели|недель|месяц|месяца|месяцев|год|года|лет|рабочий|будний|число|числа|last|first|последний|последнее|,|and|и))*)${TIME_RE}${E}`, 'iu');

// A recurrence rule. fromCompletion ("every!"): the next date counts from the completion day.
export type Rule =
  | { unit: 'day' | 'week'; n: number; fromCompletion: boolean }
  | { unit: 'month'; n: number; dom?: number; fromCompletion: boolean }
  | { unit: 'year'; n: number; month?: number; dom?: number; fromCompletion: boolean }
  | { unit: 'weekdays'; days: number[]; n?: number; fromCompletion: boolean };

// Parse a recurrence string into a rule.
export function parseRecurrence(str: string): Rule | null {
  // The time ("at 9", "в 10", "10:30") is not part of the rule.
  const s = str.toLowerCase().trim().replace(/\s+(?:(?:at|в|@)\s*\d{1,2}(?::\d{2})?(?:\s*(?:am|pm))?|\d{1,2}:\d{2})$/u, '');
  if (!/^(every|each|кажд|ежедн|еженед|ежемес|ежегод|daily|weekly|monthly|yearly|по будням)/.test(s)) return null;
  const fromCompletion = s.startsWith('every!');
  const words = s.replace(/^every!?|^each/, '').replace(/,|\band\b|\sи\s/g, ' ').trim().split(/\s+/).filter(Boolean);
  const n = Number(words.find(w => /^\d+$/.test(w))) || (words.includes('other') ? 2 : 1);
  const has = (re: RegExp): boolean => words.some(w => re.test(w)) || re.test(s);
  if (/^(ежедневно|daily)/.test(s)) return { unit: 'day', n: 1, fromCompletion };
  if (/^(еженедельно|weekly)/.test(s)) return { unit: 'week', n: 1, fromCompletion };
  if (/^(ежемесячно|monthly)/.test(s)) return { unit: 'month', n: 1, fromCompletion };
  if (/^(ежегодно|yearly)/.test(s)) return { unit: 'year', n: 1, fromCompletion };
  if (has(/^(workday|weekday|рабочий|будний)$|по будням/)) return { unit: 'weekdays', days: [1, 2, 3, 4, 5], fromCompletion };
  const wds = words.map(wdIndex).filter(i => i >= 0);
  if (wds.length && !has(/^(last|first|последн)/)) return { unit: 'weekdays', days: [...new Set(wds)].sort(), n, fromCompletion };
  const mi = words.map(monIndex).findIndex(i => i >= 0);
  if (mi >= 0) {
    const d = Number(words.find(w => /^\d+/.test(w))?.match(/^\d+/)?.[0]);
    return { unit: 'year', n: 1, month: monIndex(words[mi]!), dom: d || 1, fromCompletion };
  }
  if (has(/^(last|последний|последнее)$/) && has(/^(day|день|число)$/)) return { unit: 'month', n: 1, dom: 31, fromCompletion };
  if (has(/^(days?|день|дня|дней)$/)) return { unit: 'day', n, fromCompletion };
  if (has(/^(weeks?|неделю|недели|недель)$/)) return { unit: 'week', n, fromCompletion };
  if (has(/^(months?|месяц|месяца|месяцев)$/)) return { unit: 'month', n, fromCompletion };
  if (has(/^(years?|год|года|лет)$/)) return { unit: 'year', n, fromCompletion };
  const dom = words.find(w => /^\d+(st|nd|rd|th)?$/.test(w));
  if (dom && (has(/^(число|числа)$/) || /st|nd|rd|th/.test(dom) || words.length === 1)) return { unit: 'month', n: 1, dom: parseInt(dom), fromCompletion };
  return null;
}

function step(rule: Rule, d: Date): Date {
  switch (rule.unit) {
    case 'day': return addDays(d, rule.n);
    case 'week': return addDays(d, 7 * rule.n);
    case 'month': return addMonths(d, rule.n, rule.dom ?? d.getDate());
    case 'year': return rule.month !== undefined
      ? addMonths(new Date(d.getFullYear() + 1, rule.month, 1), 0, rule.dom ?? 1)
      : addMonths(d, 12 * rule.n);
    case 'weekdays': { let x = addDays(d, 1); for (let i = 0; i < 8 && !rule.days.includes(x.getDay()); i++) x = addDays(x, 1); return x; }
  }
}

// First occurrence on/after `from` (for a newly typed recurring date).
export function firstOccurrence(rule: Rule, from: Date): Date {
  const t = startOfDay(from);
  if (rule.unit === 'weekdays') return rule.days.includes(t.getDay()) ? t : step(rule, t);
  if (rule.unit === 'month' && rule.dom) { const x = addMonths(t, 0, rule.dom); return x >= t ? x : addMonths(t, 1, rule.dom); }
  if (rule.unit === 'year' && rule.month !== undefined) { const x = addMonths(new Date(t.getFullYear(), rule.month, 1), 0, rule.dom ?? 1); return x >= t ? x : step(rule, x); }
  return t;
}

// Next due date after completing a recurring task. Returns 'YYYY-MM-DD[THH:MM]' or null.
export function nextDueDate(due: { date?: string | null; string?: string | null; recurring?: boolean }, today: Date = new Date()): string | null {
  const rule = parseRecurrence(due.string || '');
  if (!rule) return null;
  const t = startOfDay(today);
  let d = rule.fromCompletion || !due.date ? t : fromYmd(due.date);
  d = step(rule, d);
  for (let i = 0; i < 1000 && d <= t; i++) d = step(rule, d);
  const time = due.date && due.date.length > 10 ? due.date.slice(10) : '';
  return ymd(d) + time;
}

// Parse a standalone date phrase (date picker input). Returns a due object or null.
export function parseDue(str: string, today: Date = new Date()): Due | null {
  const s = str.trim();
  if (!s) return null;
  const r = findDue(s, today);
  return r && r.start === 0 && r.end >= s.replace(/\s+$/, '').length ? r.due : null;
}

export interface DueMatch { start: number; end: number; due: Due }

// Find the first date / recurrence phrase in text.
export function findDue(text: string, today: Date = new Date()): DueMatch | null {
  const t = startOfDay(today);
  let best: DueMatch | null = null;
  const rm = RECUR_RE.exec(text);
  if (rm && rm[1]!.trim().split(/\s+/).length > 0) {
    const str = rm[1]!.trim();
    const rule = parseRecurrence(str);
    if (rule) {
      const time = timeFrom(rm, 2);
      best = { start: rm.index, end: rm.index + rm[0].length, due: { date: ymd(firstOccurrence(rule, t)) + (time ? 'T' + time : ''), string: rm[0].trim(), recurring: true } };
    }
  }
  for (const [src, fn] of DATE_RULES) {
    const re = new RegExp(`${B}${src}${TIME_RE}${E}`, 'iu');
    const m = re.exec(text);
    if (!m) continue;
    if (best && (best.due.recurring ? m.index >= best.start && m.index < best.end : m.index >= best.start)) continue;
    const d = fn(m, t);
    if (!d || isNaN(d.getTime())) continue;
    const groups = (src.match(/\((?!\?)/g) || []).length;
    const time = timeFrom(m, groups + 1);
    best = { start: m.index, end: m.index + m[0].length, due: { date: ymd(d) + (time ? 'T' + time : ''), string: m[0].trim(), recurring: false } };
  }
  return best;
}

// ---- formatting (English UI) ----
const MON_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WD_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export { MON_SHORT, MON_LONG, WD_SHORT, WD_LONG };

// "Today", "Tomorrow", "Yesterday", "Wednesday" (within a week), "27 Nov", "5 May 2027"; time appended as " 10:00".
export function fmtDate(s: string | null | undefined, today: Date = new Date()): string {
  if (!s) return '';
  const d = fromYmd(s);
  const t = startOfDay(today);
  const diff = Math.round((d.getTime() - t.getTime()) / 864e5);
  const time = s.length > 10 ? ' ' + s.slice(11, 16) : '';
  if (diff === 0) return 'Today' + time;
  if (diff === 1) return 'Tomorrow' + time;
  if (diff === -1) return 'Yesterday' + time;
  if (diff > 1 && diff < 7) return WD_LONG[d.getDay()] + time;
  return `${d.getDate()} ${MON_SHORT[d.getMonth()]}` + (d.getFullYear() !== t.getFullYear() ? ` ${d.getFullYear()}` : '') + time;
}

// CSS class for date chip color: overdue / today / tomorrow / week / later.
export function dateClass(s: string | null | undefined, today: Date = new Date()): string {
  if (!s) return '';
  const diff = Math.round((fromYmd(s).getTime() - startOfDay(today).getTime()) / 864e5);
  if (diff < 0) return 'overdue';
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff < 7) return 'week';
  return 'later';
}
