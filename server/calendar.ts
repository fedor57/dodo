// Calendars as a read-only source (docs/storage-format.md, Calendar events): the server reads a calendar's secret
// iCal address (data/config.json `calendars`) and keeps sources/calendar/<id>/ in the Space in step
// with it, one file per event or recurring series, in one commit per sync that changed something.
// Only events with an occurrence from two weeks ago to half a year ahead are kept; the rest of the
// history stays in git. The URL is a secret: it is never logged or written to the repo.
import { slugify, localStamp, uniqueSlug } from './format.ts';
import { reach } from './cross.ts';
import { serializeEvent, EVENTS } from './kinds/event.ts';
import { occursFrom } from '../shared/recur.ts';
import { addDays, fromYmd, ymd } from '../shared/dates.ts';
import type { CalendarConfig, EventFile, People, SpaceFile } from './types.ts';
import { CALENDAR_API, type Google } from './google.ts';
import type { Space } from './store.ts';
import type { App } from './types.ts';

// ---------- iCal (RFC 5545): the parts events need ----------
export interface IcsProp { name: string; params: Record<string, string>; value: string }
export type IcsEvent = IcsProp[];

/** The VEVENTs of a calendar file, each as its properties (alarms inside are skipped). */
export function parseIcs(text: string): IcsEvent[] {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const out: IcsEvent[] = [];
  const stack: string[] = [];
  let cur: IcsEvent | null = null;
  for (const line of lines) {
    if (!line) continue;
    const prop = parseProp(line);
    if (!prop) continue;
    if (prop.name === 'BEGIN') { stack.push(prop.value.toUpperCase()); if (prop.value.toUpperCase() === 'VEVENT') cur = []; continue; }
    if (prop.name === 'END') { const c = stack.pop(); if (c === 'VEVENT' && cur) { out.push(cur); cur = null; } continue; }
    if (cur && stack[stack.length - 1] === 'VEVENT') cur.push(prop);
  }
  return out;
}

function parseProp(line: string): IcsProp | null {
  let i = 0, quoted = false;
  for (; i < line.length; i++) { const c = line[i]; if (c === '"') quoted = !quoted; else if (c === ':' && !quoted) break; }
  if (i >= line.length) return null;
  const [name, ...ps] = line.slice(0, i).split(';');
  const params: Record<string, string> = {};
  for (const p of ps) { const k = p.indexOf('='); if (k > 0) params[p.slice(0, k).toUpperCase()] = p.slice(k + 1).replace(/^"|"$/g, ''); }
  return { name: name!.toUpperCase(), params, value: line.slice(i + 1) };
}

const unescape = (v: string) => v.replace(/\\([\\;,nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
const get = (ev: IcsEvent, name: string) => ev.find(p => p.name === name);
const text = (ev: IcsEvent, name: string): string | null => { const p = get(ev, name); return p ? unescape(p.value).trim() || null : null; };

// ---------- times: to the Space's local wall time ----------
const validTz = (tz: string | undefined): tz is string => { if (!tz) return false; try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };
/** The UTC instant of a wall time in a time zone. */
function wallToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const offset = (at: number) => { const s = localStamp(tz, new Date(at)); return Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10), +s.slice(11, 13), +s.slice(14, 16)) - at; };
  const first = guess - offset(guess);
  return guess - offset(first);
}

/** A DATE or DATE-TIME property as local "YYYY-MM-DD" (time null) or "YYYY-MM-DD HH:MM" in `tz`. */
export function icsTime(p: IcsProp | undefined, tz: string): { date: string; time: string | null } | null {
  if (!p) return null;
  const v = p.value.trim();
  const dm = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (dm) return { date: `${dm[1]}-${dm[2]}-${dm[3]}`, time: null };
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!m) return null;
  const [y, mo, d, h, mi] = [+m[1]!, +m[2]!, +m[3]!, +m[4]!, +m[5]!];
  let stamp: string;
  if (m[7]) stamp = localStamp(tz, new Date(Date.UTC(y, mo - 1, d, h, mi)));
  else if (validTz(p.params.TZID) && p.params.TZID !== tz) stamp = localStamp(tz, new Date(wallToUtc(y, mo, d, h, mi, p.params.TZID)));
  else stamp = `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`; // floating, or already the Space's zone
  return { date: stamp.slice(0, 10), time: stamp.slice(11, 16) };
}

/** DURATION ("PT1H30M", "P1D") in minutes. */
function durationMinutes(v: string | null): number | null {
  const m = v && /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:\d+S)?)?$/.exec(v);
  return m ? ((+(m[1] || 0) * 7 + +(m[2] || 0)) * 24 + +(m[3] || 0)) * 60 + +(m[4] || 0) : null;
}
const shift = (date: string, n: number) => ymd(addDays(fromYmd(date), n));
const addMinutes = (date: string, time: string, min: number): string => {
  const t = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), +time.slice(0, 2), +time.slice(3, 5)) + min * 6e4;
  return new Date(t).toISOString().slice(0, 16).replace('T', ' ');
};

// ---------- raw events: what any calendar says, before dodo's rules ----------
/** One event as a calendar gives it, in the Space's local time. */
export interface RawEvent {
  uid: string;
  /** for a changed or cancelled occurrence of a series: the date it was originally on */
  original: string | null;
  cancelled: boolean;
  title: string;
  start: { date: string; time: string | null };
  /** iCal end: exclusive for all-day events */
  end: { date: string; time: string | null } | null;
  durationMin: number | null;
  rrule: string | null;
  exdates: string[];
  location: string | null;
  url: string | null;
  attendees: string[];
}

export function rawFromIcs(ics: string, tz: string): RawEvent[] {
  const out: RawEvent[] = [];
  for (const ev of parseIcs(ics)) {
    const uid = text(ev, 'UID'), start = icsTime(get(ev, 'DTSTART'), tz);
    if (!uid || !start) continue;
    out.push({
      uid, original: icsTime(get(ev, 'RECURRENCE-ID'), tz)?.date ?? null, cancelled: text(ev, 'STATUS')?.toUpperCase() === 'CANCELLED',
      title: text(ev, 'SUMMARY') || '', start, end: icsTime(get(ev, 'DTEND'), tz), durationMin: durationMinutes(text(ev, 'DURATION')),
      rrule: get(ev, 'RRULE')?.value.trim() || null, exdates: exdatesOf(ev.filter(p => p.name === 'EXDATE'), tz),
      location: text(ev, 'LOCATION'), url: text(ev, 'URL'),
      attendees: ev.filter(p => p.name === 'ATTENDEE').map(p => p.value.replace(/^mailto:/i, '').toLowerCase()),
    });
  }
  return out;
}
const exdatesOf = (props: IcsProp[], tz: string): string[] =>
  props.flatMap(p => p.value.split(',').map(v => icsTime({ ...p, value: v }, tz)?.date)).filter((d): d is string => !!d);

/** Google Calendar API events (singleEvents=false, showDeleted=true) as raw events. */
export function rawFromGoogle(items: unknown[], tz: string): RawEvent[] {
  const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
  const when = (w: unknown): RawEvent['start'] | null => {
    if (!isObj(w)) return null;
    if (typeof w.date === 'string') return { date: w.date, time: null };
    if (typeof w.dateTime === 'string') { const st = localStamp(tz, new Date(w.dateTime)); return { date: st.slice(0, 10), time: st.slice(11, 16) }; }
    return null;
  };
  const out: RawEvent[] = [];
  for (const e of items) {
    if (!isObj(e)) continue;
    const uid = typeof e.recurringEventId === 'string' ? e.recurringEventId : typeof e.id === 'string' ? e.id : null;
    const start = when(e.start), original = isObj(e.originalStartTime) ? when(e.originalStartTime)?.date ?? null : null;
    if (!uid || (!start && !original)) continue;
    const rec = Array.isArray(e.recurrence) ? e.recurrence.map(String) : [];
    out.push({
      uid, original, cancelled: e.status === 'cancelled', title: typeof e.summary === 'string' ? e.summary : '',
      start: start ?? { date: original!, time: null }, end: when(e.end), durationMin: null,
      rrule: rec.find(r => r.startsWith('RRULE:'))?.slice(6) ?? null,
      exdates: exdatesOf(rec.filter(r => r.startsWith('EXDATE')).map(r => parseProp(r)).filter((p): p is IcsProp => !!p), tz),
      location: typeof e.location === 'string' ? e.location : null, url: typeof e.htmlLink === 'string' ? e.htmlLink : null,
      attendees: Array.isArray(e.attendees) ? e.attendees.filter(isObj).map(a => String(a.email ?? '').toLowerCase()).filter(Boolean) : [],
    });
  }
  return out;
}

// ---------- who ----------
const nameIn = (title: string, name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(title);

/** Who an event is for: members invited or named in the title; else the calendar's default. */
function whoOf(ev: RawEvent, space: SpaceFile, def: CalendarConfig['who']): People | null {
  const found = space.members.filter(m => (m.email && ev.attendees.includes(m.email.toLowerCase())) || nameIn(ev.title, m.name));
  if (found.length) return found.length === space.members.length && found.length > 1 ? 'all' : found.map(m => m.name);
  const d = (Array.isArray(def) ? def : def ? [def] : []).map(String);
  if (d.some(x => x.toLowerCase() === 'all')) return 'all';
  const names = d.map(x => space.members.find(m => m.name.toLowerCase() === x.toLowerCase() || m.email?.toLowerCase() === x.toLowerCase())?.name).filter((x): x is string => !!x);
  return names.length ? names : null;
}

// ---------- raw events -> files ----------
/** The first day a calendar keeps events from: the Monday of last week. An event stays until a full
 * calendar week has passed after it ended, so past events leave once a week, in one commit. */
export function keepFrom(today: string): string {
  const d = fromYmd(today);
  return shift(ymd(d), -((d.getDay() + 6) % 7) - 7);
}

/** Has the event (every occurrence of a series) ended before `from`? */
export function endedBefore(e: Pick<EventFile, 'start' | 'end' | 'repeat' | 'except'>, from: string): boolean {
  const first = e.start.slice(0, 10), last = e.end ? e.end.slice(0, 10) : first;
  const span = Math.round((fromYmd(last).getTime() - fromYmd(first).getTime()) / 864e5); // extra days an occurrence lasts
  return e.repeat ? !occursFrom(e.repeat, first, shift(from, -span), e.except) : last < from;
}

/** The event files a calendar should have today. Paths are the wanted names, "<start date>-<title
 * as a slug>" so a folder sorts by time (a series by its first date): the sync keeps existing
 * names and makes new ones unique.
 * Every event that has not ended before keepFrom(today), however far ahead: a series is one file. */
export function eventsFrom(raws: RawEvent[], cal: CalendarConfig, space: SpaceFile, today: string): EventFile[] {
  const from = keepFrom(today);
  const moved = new Map<string, string[]>(); // UID -> original dates of moved or cancelled occurrences
  for (const ev of raws) if (ev.original) moved.set(ev.uid, [...(moved.get(ev.uid) || []), ev.original]);
  const out: EventFile[] = [];
  for (const ev of raws) {
    if (ev.cancelled) continue;
    const start = ev.start;
    // the end: an all-day end is exclusive in iCal, dodo writes the last day
    let end: string | null = null;
    if (start.time === null) {
      const last = ev.end ? shift(ev.end.date, -1) : ev.durationMin ? shift(start.date, Math.ceil(ev.durationMin / 1440) - 1) : start.date;
      end = last > start.date ? last : null;
    } else {
      const stamp = ev.end ? `${ev.end.date} ${ev.end.time ?? '00:00'}` : ev.durationMin ? addMinutes(start.date, start.time, ev.durationMin) : null;
      end = stamp && stamp > `${start.date} ${start.time}` ? stamp : null;
    }
    const repeat = ev.original ? null : ev.rrule;
    const except = ev.original ? [] : [...new Set([...ev.exdates, ...(moved.get(ev.uid) || [])])].sort();
    if (endedBefore({ start: start.date, end, repeat, except }, from)) continue;
    const title = ev.title.replace(/\s+/g, ' ').trim() || '(no title)';
    const id = ev.original ? `${cal.id}:${ev.uid}#${ev.original}` : `${cal.id}:${ev.uid}`;
    out.push({
      path: `${EVENTS}/${cal.id}/${start.date}-${slugify(title, 'event')}`, id, calendar: cal.id, title, name: null,
      who: whoOf(ev, space, cal.who), start: start.time === null ? start.date : `${start.date} ${start.time}`, end,
      repeat, except, location: ev.location?.replace(/\s+/g, ' ').trim() || null, url: ev.url, extra: {},
    });
  }
  return out;
}

// ---------- the sync ----------
/** removed: gone from the calendar; cleared: past events taken out at a week's end. */
export interface SyncResult { added: number; changed: number; removed: number; cleared: number }

/** Bring sources/calendar/<cal.id>/ in step with the calendar's events, in one commit when it
 * changed. Files are named "<start date>-<title as a slug>" ("-2" when taken) and matched to
 * calendar events by the `id` inside, never by name. Kept from the files: their names (until the
 * event's title or start date changes: then the file is renamed and links to it are rewritten, as
 * for a task), a `name` and a `who` someone wrote, and keys the sync does not write.
 * Past events (see keepFrom) are cleared, except those a plan line or a link points at: they are
 * part of the record. */
export async function applyCalendar(s: Space, cal: CalendarConfig, raws: RawEvent[], todayIs?: string): Promise<SyncResult> {
  const r: SyncResult = { added: 0, changed: 0, removed: 0, cleared: 0 };
  let unbound = 0;
  const msg = () => `Calendar ${cal.id}: ${[r.added && `${r.added} new`, r.changed && `${r.changed} changed`, r.removed && `${r.removed} removed`, r.cleared && `${r.cleared} past cleared`, unbound && `${unbound} cop${unbound === 1 ? 'y' : 'ies'} unlinked`].filter(Boolean).join(', ')}`;
  return s.change(msg, null, async (tx, data) => {
    const today = todayIs ?? localStamp(data.space.timezone).slice(0, 10);
    // A copy loses its binding: of files with one calendar id, the first (by name) keeps it, the
    // others are written without one. A file without an id is not the sync's: it is left alone.
    const mine: EventFile[] = [];
    const ids = new Set<string>();
    for (const e of [...data.events.values()].filter(e => e.calendar === cal.id && e.id !== e.path).sort((a, b) => a.path.localeCompare(b.path))) {
      if (!ids.has(e.id)) { ids.add(e.id); mine.push(e); continue; }
      await tx.write(e.path + '.yaml', serializeEvent(e).replace(/^id: .*\n/m, ''));
      unbound++;
    }
    const fresh = eventsFrom(raws, cal, data.space, today);
    const freshIds = new Set(fresh.map(f => f.id));
    const taken = new Set(mine.map(e => e.path));
    const from = keepFrom(today);
    const missing = mine.filter(e => !freshIds.has(e.id));
    const past = missing.filter(e => endedBefore(e, from));
    const linked = await linkedPaths(s, past.map(e => e.path));
    for (const gone of missing) {
      if (past.includes(gone)) { if (linked.has(gone.path)) continue; r.cleared++; } else r.removed++;
      await tx.remove(gone.path + '.yaml');
      taken.delete(gone.path);
    }
    const byId = new Map(mine.map(e => [e.id, e]));
    const place = (wanted: string): string => {
      const p = uniqueSlug(wanted, x => taken.has(x));
      taken.add(p);
      return p;
    };
    for (const f of fresh) {
      const old = byId.get(f.id);
      let path = old?.path ?? place(f.path);
      if (old && (slugify(old.title, 'event') !== slugify(f.title, 'event') || old.start.slice(0, 10) !== f.start.slice(0, 10))) { // retitled or moved: rename, rewrite links
        taken.delete(old.path);
        path = place(f.path);
        if (path !== old.path) { await tx.rename(old.path + '.yaml', path + '.yaml'); await tx.rewriteLinks(old.path, path); }
      }
      const next: EventFile = old ? { ...f, path, name: old.name, who: old.who ?? f.who, extra: old.extra } : { ...f, path };
      const text = serializeEvent(next);
      if (old && old.path === path && serializeEvent(old) === text) continue;
      await tx.write(path + '.yaml', text);
      if (old) r.changed++; else r.added++;
    }
    return r;
  });
}

/** Which of the event paths something in the Space points at (a plan line or a [[link]]), or a goal of a
 * Space that may link here. */
async function linkedPaths(s: Space, paths: string[]): Promise<Set<string>> {
  if (!paths.length) return new Set();
  const out = await s.git(['grep', '--untracked', '-h', '-o', '-F', ...paths.flatMap(p => ['-e', p]), '--', '.', `:!${EVENTS}`]).catch(() => '');
  const goals = s.others.filter(o => reach(o, s.id)).flatMap(o => [...o.data.goals.values()]).flatMap(g => g.links);
  return new Set([...out.split('\n').filter(Boolean), ...paths.filter(p => goals.includes(`${s.id}:${p}`))]);
}

/** Read a calendar (its iCal address, or a connected Google account) and apply it. Errors name the
 * calendar, never its secret address. */
export async function syncCalendar(s: Space, cal: CalendarConfig, google: Google): Promise<SyncResult> {
  const tz = s.data.space.timezone;
  let raws: RawEvent[];
  if (cal.google) {
    const items: unknown[] = [];
    const timeMin = `${shift(keepFrom(localStamp(tz).slice(0, 10)), -1)}T00:00:00Z`; // a day early: time zones
    let page: string | null = null;
    do {
      const q = new URLSearchParams({ singleEvents: 'false', showDeleted: 'true', maxResults: '2500', timeMin, ...(page ? { pageToken: page } : {}) });
      const j = await google.get(cal.google.account, `${CALENDAR_API}/calendars/${encodeURIComponent(cal.google.calendar)}/events?${q}`);
      const o = typeof j === 'object' && j !== null ? j as Record<string, unknown> : {};
      if (Array.isArray(o.items)) items.push(...o.items);
      page = typeof o.nextPageToken === 'string' ? o.nextPageToken : null;
    } while (page);
    raws = rawFromGoogle(items, tz);
  } else if (cal.url) {
    let res: Response;
    try { res = await fetch(cal.url, { signal: AbortSignal.timeout(30000), redirect: 'follow' }); }
    catch (e) { throw new Error(`could not fetch calendar ${cal.id}: ${(e as Error).name}`); }
    if (!res.ok) throw new Error(`calendar ${cal.id}: HTTP ${res.status}`);
    const ics = await res.text();
    if (!ics.includes('BEGIN:VCALENDAR')) throw new Error(`calendar ${cal.id}: not an iCal file`);
    raws = rawFromIcs(ics, tz);
  } else throw new Error(`calendar ${cal.id}: give url or google`);
  return applyCalendar(s, cal, raws);
}

// ---------- all calendars of the config ----------
const lastRun = new Map<string, number>();

/** Sync the configured calendars (of the given Spaces, or all), each at most once per `minGap` ms.
 * Problems are logged per calendar and do not stop the others. */
export async function syncCalendars(app: App, spaceIds: string[] | null = null, minGap = 60000): Promise<void> {
  await Promise.all((app.config.calendars || []).filter(c => !spaceIds || spaceIds.includes(c.space)).map(async cal => {
    const key = `${cal.space}/${cal.id}`;
    if (Date.now() - (lastRun.get(key) ?? 0) < minGap) return;
    lastRun.set(key, Date.now());
    const s = app.spaces.find(x => x.id === cal.space);
    if (!s) return console.error(`calendar ${cal.id}: no Space ${cal.space}`);
    try {
      const r = await syncCalendar(s, cal, app.google);
      if (r.added || r.changed || r.removed || r.cleared) console.log(`[${s.id}] calendar ${cal.id}: ${r.added} new, ${r.changed} changed, ${r.removed} removed, ${r.cleared} past cleared`);
    } catch (e) { console.error(`[${s.id}] calendar ${cal.id}: ${(e as Error).message}`); }
  }));
}
