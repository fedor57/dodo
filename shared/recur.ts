// Recurring calendar events: the RRULE subset that family calendars use (RFC 5545 §3.3.10),
// evaluated on local dates. FREQ DAILY / WEEKLY / MONTHLY / YEARLY with INTERVAL, COUNT, UNTIL,
// BYDAY (with ordinals for months: 2MO, -1FR), BYMONTHDAY and BYMONTH. Rules with other parts
// (BYSETPOS, BYHOUR, ...) are not understood: such an event shows on its first date only.
import { addDays, fromYmd, ymd } from './dates.ts';

export interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count: number | null;
  /** last possible date, "YYYY-MM-DD" */
  until: string | null;
  /** weekday 0 = Sunday; n: the n-th in the month (negative: from the end), 0 = every */
  byDay: { n: number; wd: number }[];
  byMonthDay: number[];
  /** 1..12 */
  byMonth: number[];
}

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const KNOWN = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'WKST']);

export function parseRule(text: string): Rule | null {
  const parts = new Map(text.replace(/^RRULE:/i, '').split(';').filter(Boolean).map(p => {
    const [k, v = ''] = p.split('=');
    return [k!.trim().toUpperCase(), v.trim().toUpperCase()] as const;
  }));
  const freq = parts.get('FREQ');
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null;
  if ([...parts.keys()].some(k => !KNOWN.has(k))) return null;
  const nums = (k: string) => (parts.get(k) || '').split(',').filter(Boolean).map(Number);
  const byDay: Rule['byDay'] = [];
  for (const d of (parts.get('BYDAY') || '').split(',').filter(Boolean)) {
    const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d);
    if (!m) return null;
    byDay.push({ n: m[1] ? Number(m[1]) : 0, wd: DAYS.indexOf(m[2]!) });
  }
  const until = parts.get('UNTIL');
  const r: Rule = {
    freq, interval: Math.max(1, Number(parts.get('INTERVAL') || 1) || 1),
    count: parts.has('COUNT') ? Math.max(0, Number(parts.get('COUNT')) || 0) : null,
    until: until && /^\d{8}/.test(until) ? `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}` : null,
    byDay, byMonthDay: nums('BYMONTHDAY'), byMonth: nums('BYMONTH'),
  };
  if ([...r.byMonthDay, ...r.byMonth].some(n => !Number.isInteger(n))) return null;
  return r;
}

const daysIn = (y: number, m0: number) => new Date(y, m0 + 1, 0).getDate();
const monday = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));
const daysBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 864e5);

/** Is the weekday rule {n, wd} met by date d within its month? */
function nthInMonth(d: Date, { n, wd }: { n: number; wd: number }): boolean {
  if (d.getDay() !== wd) return false;
  if (n === 0) return true;
  const k = n > 0 ? Math.ceil(d.getDate() / 7) : -Math.ceil((daysIn(d.getFullYear(), d.getMonth()) - d.getDate() + 1) / 7);
  return k === n;
}
const monthDayOk = (d: Date, list: number[]) => list.some(n => (n > 0 ? d.getDate() === n : daysIn(d.getFullYear(), d.getMonth()) + n + 1 === d.getDate()));

/** Would the rule (ignoring COUNT, UNTIL and EXDATE) start an occurrence on `date`? */
function matches(r: Rule, start: Date, d: Date): boolean {
  if (d < start) return false;
  if (r.byMonth.length && !r.byMonth.includes(d.getMonth() + 1)) return false;
  switch (r.freq) {
    case 'DAILY':
      if (daysBetween(start, d) % r.interval) return false;
      if (r.byDay.length && !r.byDay.some(x => x.wd === d.getDay())) return false;
      return !r.byMonthDay.length || monthDayOk(d, r.byMonthDay);
    case 'WEEKLY':
      if ((daysBetween(monday(start), monday(d)) / 7) % r.interval) return false;
      return r.byDay.length ? r.byDay.some(x => x.wd === d.getDay()) : d.getDay() === start.getDay();
    case 'MONTHLY': {
      const months = (d.getFullYear() - start.getFullYear()) * 12 + d.getMonth() - start.getMonth();
      if (months % r.interval) return false;
      if (r.byMonthDay.length) return monthDayOk(d, r.byMonthDay);
      if (r.byDay.length) return r.byDay.some(x => nthInMonth(d, x));
      return d.getDate() === start.getDate();
    }
    case 'YEARLY': {
      if ((d.getFullYear() - start.getFullYear()) % r.interval) return false;
      if (!r.byMonth.length && d.getMonth() !== start.getMonth()) return false;
      if (r.byMonthDay.length) return monthDayOk(d, r.byMonthDay);
      if (r.byDay.length) return r.byDay.some(x => nthInMonth(d, x));
      return d.getDate() === start.getDate();
    }
  }
}

/** Does a recurring event whose first occurrence is on `start` ("YYYY-MM-DD") start one on `date`?
 * `except`: dates taken out (EXDATE, and occurrences moved elsewhere). An unknown rule: only `start`. */
export function startsOn(rule: string | null, start: string, date: string, except: readonly string[] = []): boolean {
  if (date < start || except.includes(date)) return false;
  if (!rule) return date === start;
  const r = parseRule(rule);
  if (!r) return date === start;
  if (r.until && date > r.until) return false;
  const s = fromYmd(start), d = fromYmd(date);
  if (!matches(r, s, d)) return false;
  if (r.count === null) return true;
  // COUNT counts every generated occurrence (excluded ones too) from the start
  let n = 0;
  for (let x = s; x <= d; x = addDays(x, 1)) if (matches(r, s, x) && ++n > r.count) return false;
  return true;
}

/** The dates in [from, to] on which the event starts an occurrence. */
export function startsBetween(rule: string | null, start: string, from: string, to: string, except: readonly string[] = []): string[] {
  const out: string[] = [];
  for (let x = fromYmd(from > start ? from : start); ymd(x) <= to; x = addDays(x, 1)) if (startsOn(rule, start, ymd(x), except)) out.push(ymd(x));
  return out;
}

/** The first day from `from` on that the event starts on, within a year; null: none. */
export function nextStart(rule: string | null, start: string, from: string, except: readonly string[] = []): string | null {
  if (start >= from && startsOn(rule, start, start, except)) return start;
  if (!rule) return null;
  for (let x = fromYmd(from), n = 0; n <= 366; x = addDays(x, 1), n++) if (startsOn(rule, start, ymd(x), except)) return ymd(x);
  return null;
}

/** Does the event start an occurrence on `from` or later? No upper limit: an endless rule always
 * does; a rule with UNTIL or COUNT is followed to its last occurrence. An unknown rule: only `start`. */
export function occursFrom(rule: string | null, start: string, from: string, except: readonly string[] = []): boolean {
  const r = rule ? parseRule(rule) : null;
  if (!r) return start >= from && !except.includes(start);
  if (r.count === null && r.until === null) return true;
  const s = fromYmd(start);
  let n = 0;
  for (let x = s; ; x = addDays(x, 1)) {
    const d = ymd(x);
    if (r.until && d > r.until) return false;
    if (!matches(r, s, x)) continue;
    if (r.count !== null && ++n > r.count) return false;
    if (d >= from && !except.includes(d)) return true;
  }
}
