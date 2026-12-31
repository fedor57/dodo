// Goals (docs/product.md, Goals; docs/storage-format.md, Goals). Three parts:
//  - focus: which goals a period shows. A goal's scale is not a field: it is that of the latest plan
//    file that names it. A period without `planned` also shows what the periods before it left.
//  - records: a goal's history. Only what a person wrote is stored; what tasks and lower goals give is computed
//    here on every read, from the goal's first day on, so undoing a task takes its mark away.
//  - changes, inside one change (tx) like engine.ts.
import fs from 'node:fs/promises';
import { archivedPath, cached, completed, projectOfHome, ticked, type DoneTask } from './archive.ts';
import { doneBy, follow, reach, readVersion } from './cross.ts';
import { projectAt, taskAt, todayIn } from './engine.ts';
import { fail } from './errors.ts';
import { localStamp, normStamp, rewriteLinks, slugify } from './format.ts';
import { isEvent } from './kinds/event.ts';
import { GOALS, goalName, goalPath, keepsTitle, parseGoal, serializeGoal, sortedItems } from './kinds/goal.ts';
import { emptyPlan, lineContext, parsePlan, planPath, serializePlan } from './kinds/plan.ts';
import { parseTask } from './kinds/task.ts';
import { addDays, fromYmd, ymd } from '../shared/dates.ts';
import { refTo, splitRef } from '../shared/ids.ts';
import { isBad, linkTarget } from '../shared/lines.ts';
import { isRoutine, PERIOD_KINDS, periodKind, periodLabel, periodOf, periodRange, rhythmOf, shiftPeriod, weekDates, WEEKDAYS, type PeriodKind } from '../shared/rhythm.ts';
import type { GoalCard, GoalDetail, GoalLinks, GoalPeriod, GoalRecord, GoalRef, GoalsPage, GoalTab, MarkCount, MarkKind, PlanOp } from '../shared/types.ts';
import type { Move, Space, Tx } from './store.ts';
import type { GoalFile, GoalItem, PlanFile, SpaceData, Task, TaskComment, TaskFile } from './types.ts';

const dirOf = (p: string): string => p.slice(0, p.lastIndexOf('/'));
const baseOf = (p: string): string => p.slice(p.lastIndexOf('/') + 1);
const rangeOf = (period: string) => periodRange(period)!;
/** Today in the Space, "YYYY-MM-DD". */
export const todayOf = (data: SpaceData): string => ymd(todayIn(data.space.timezone));

export const findGoal = (data: SpaceData, ref: string): GoalFile => data.goals.get(goalPath(ref)) ?? fail(404, `No such goal: ${ref}`);

/** The scales a period may have in this Space: those of space.yaml, and life. */
export const scalesOf = (data: SpaceData): PeriodKind[] =>
  (data.space.goals.length ? [...data.space.goals, 'life'] : fail(400, 'This Space has no goals: add "goals: [week, month, season, year]" (the scales in use) to its space.yaml'));

/** The period a request asks for: by its id, or the current one of a scale (default: the smallest in use). */
export function askedPeriod(data: SpaceData, period: unknown, scale: unknown): string {
  const scales = scalesOf(data);
  const kind = period ? periodKind(String(period)) : scale ? PERIOD_KINDS.find(k => k === scale) ?? null : scales[0]!;
  if (!kind) fail(400, period ? `${period} is not a period (a week is named by its Sunday, like 2027-01-W1; a month 2027-01, a season 2027-winter, a year 2027, life)` : `scale must be one of ${scales.join(', ')}`);
  if (!scales.includes(kind!)) fail(400, `This Space has no ${kind} goals (its scales: ${scales.join(', ')})`);
  return period ? String(period) : periodOf(kind!, todayOf(data));
}

// ---------- focus ----------
/** The periods whose plan file names the goal, by when they end (of two that end together the larger last). */
export function periodsWith(data: SpaceData, path: string): string[] {
  const name = goalName(path);
  return [...data.plans.values()].filter(p => p.goals.includes(name)).map(p => p.period).sort((a, b) =>
    rangeOf(a).to.localeCompare(rangeOf(b).to) || PERIOD_KINDS.indexOf(periodKind(a)!) - PERIOD_KINDS.indexOf(periodKind(b)!));
}

/** A goal's scale: that of the last period it was put in; null when it never was in one. */
export function scaleOf(data: SpaceData, path: string): PeriodKind | null {
  const last = periodsWith(data, path).at(-1);
  return last ? periodKind(last) : null;
}

/** The goals a period shows: its own, and until it is planned the carried ones, with the period each comes
 * from. Going back stops at a planned period: what that one does not name, a person let go. */
export function focusOf(data: SpaceData, p: PlanFile): { own: string[]; carried: { path: string; from: string }[] } {
  const known = (name: string) => data.goals.has(goalPath(name));
  const own = p.goals.filter(known).map(goalPath);
  const carried: { path: string; from: string }[] = [];
  const kind = periodKind(p.period)!;
  if (kind === 'life' || p.planned) return { own, carried };
  const { from } = rangeOf(p.period);
  const seen = new Set(own);
  const since = kind === 'week' ? ymd(addDays(fromYmd(from), -28)) : ''; // weeks: four back at most
  const before = [...data.plans.values()].filter(x => periodKind(x.period) === kind && rangeOf(x.period).to < from && rangeOf(x.period).from >= since)
    .sort((a, b) => rangeOf(b.period).to.localeCompare(rangeOf(a.period).to));
  for (const x of before) {
    for (const path of x.goals.filter(known).map(goalPath)) {
      if (!seen.has(path) && scaleOf(data, path) === kind) carried.push({ path, from: x.period });
      seen.add(path);
    }
    if (x.planned) break;
  }
  return { own, carried };
}

const planOf = (data: SpaceData, period: string): PlanFile => data.plans.get(period) ?? emptyPlan(period);
const isShown = (data: SpaceData, path: string, period: string): boolean => {
  const f = focusOf(data, planOf(data, period));
  return f.own.includes(path) || f.carried.some(c => c.path === path);
};

/** A goal's period: the current one while it is in focus, else the last it was in. A goal only carried moves on
 * with the others: as long as the page still shows the last period (standing), it is of that one. */
function currentPeriod(data: SpaceData, path: string): string | null {
  const last = periodsWith(data, path).at(-1);
  if (!last) return null;
  const now = periodOf(periodKind(last)!, todayOf(data));
  return isShown(data, path, now) && (ownGoals(data, now) || standing(data, periodKind(last)!) !== last) ? now : last;
}

function refOf(data: SpaceData, g: GoalFile): GoalRef {
  const period = currentPeriod(data, g.path);
  return { id: g.path, title: g.title, period, label: period && periodLabel(period, todayOf(data)) };
}
const servedBy = (data: SpaceData, g: GoalFile): GoalRef[] => g.for.flatMap(n => { const x = data.goals.get(goalPath(n)); return x ? [refOf(data, x)] : []; });
const goalsFor = (data: SpaceData, path: string): GoalFile[] => [...data.goals.values()].filter(g => g.for.includes(goalName(path)));

// ---------- records ----------
/** The day a goal's computed marks begin: the first day of the first period that has it in focus, or the day its
 * file was made when that is earlier (a goal chosen ahead). Without a period (or in life, which has no first day):
 * the day it was made, or the first day of a goal for it. */
async function startOf(s: Space, g: GoalFile, seen: string[] = []): Promise<string> {
  const first = periodsWith(s.data, g.path).filter(p => p !== 'life').map(p => rangeOf(p).from).sort()[0];
  const made = await cached(s, `made:${g.path}`, async () => {
    const at = (await s.git(['log', '--follow', '--format=%aI', '--', `${g.path}.yaml`]).catch(() => '')).split('\n').at(-1);
    return at ? localStamp(s.data.space.timezone, new Date(at)).slice(0, 10) : todayOf(s.data);
  });
  if (first) return first < made ? first : made;
  const below = await Promise.all(goalsFor(s.data, g.path).filter(x => !seen.includes(x.path)).map(x => startOf(s, x, [...seen, g.path])));
  return [made, ...below].sort()[0]!;
}

/** A task's file, live or archived (also an open one of a deleted project); null when it is gone, or in a
 * Space that cannot be read. ref: a link. */
async function taskFile(from: Space, ref: string): Promise<TaskFile | null> {
  const at = follow(from, ref);
  if (!at) return null;
  const { s, path } = at;
  return cached(s, `file:${path}`, async () => {
    const live = taskAt(s.data, path);
    if (live || !archivedPath(path)) return live ?? null;
    try { return parseTask(await fs.readFile(s.abs(`${path}.yaml`), 'utf8'), path, s.data.space.timezone); } catch { return null; }
  });
}
/** Where a task is; the link leads to a Space that can be read. */
async function taskSource(from: Space, ref: string): Promise<NonNullable<GoalRecord['task']>> {
  const { s, path } = follow(from, ref)!;
  const projectId = taskAt(s.data, path)?.project ?? await projectOfHome(s, archivedPath(path)?.home ?? path);
  return { id: path, projectId, project: projectAt(s.data, projectId)?.title ?? baseOf(projectId), ...(s === from ? {} : { space: s.id }) };
}

/** What a record came from: a task or a calendar event (also one the calendar no longer has). */
async function origin(from: Space, ref: string): Promise<Pick<GoalRecord, 'task' | 'event'>> {
  const at = follow(from, ref);
  if (at && isEvent(at.path)) return { event: { id: at.path, ...(at.s === from ? {} : { space: at.s.id }) } };
  return await taskFile(from, ref) ? { task: await taskSource(from, ref) } : {};
}
/** The title of a linked task or event: as it is now, else as last seen. */
async function titleOf(from: Space, g: GoalFile, ref: string): Promise<string | undefined> {
  const at = follow(from, ref);
  return (at?.s.data.events.get(at.path) ?? await taskFile(from, ref))?.title ?? g.titles[ref];
}
/** The events a link to one stands for: itself, and the occurrences of its series that were moved (files of their own). */
function eventsOf(s: Space, path: string): string[] {
  const id = s.data.events.get(path)?.id;
  return [path, ...(id ? [...s.data.events.values()].filter(e => e.id.startsWith(`${id}#`)).map(e => e.path) : [])];
}

/** A linked path as a test for tasks: a project has every task it had, now or in the archive; a task only
 * itself and its sub-tasks (the same name in the archive may be an earlier one). */
async function matcher(s: Space, link: string): Promise<(path: string) => boolean> {
  const home = archivedPath(link)?.home ?? link;
  const isProject = !!projectAt(s.data, link) || (!taskAt(s.data, link) && await projectOfHome(s, `${home}/x`) === home);
  return isProject ? p => (archivedPath(p)?.home ?? p).startsWith(home + '/') : p => p === link || p.startsWith(link + '/');
}

type Written = { id: string } & ({ item: GoalItem; note?: undefined } | { note: TaskComment; item?: undefined });
/** What is written in a goal, items and then notes, with ids: the time, or for a result not reached yet its star
 * and text; a number is added from the second with the same one on. */
function written(g: GoalFile): Written[] {
  const n = new Map<string, number>();
  const id = (at: string) => { const k = (n.get(at) ?? 0) + 1; n.set(at, k); return k > 1 ? `${at}~${k}` : at; };
  const time = (at: string) => id(at.replace(' ', 'T') || 'undated');
  return [...g.items.map(item => ({ id: item.open ? id(`☆ ${item.text}`) : time(item.at), item })), ...g.comments.map(note => ({ id: time(note.at), note }))];
}

const inTime = (a: GoalRecord, b: GoalRecord): number => a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? '');

const histories = new WeakMap<Space, Map<string, { version: string; records: Promise<GoalRecord[]> }>>();
/** Everything that happened for a goal, oldest first. Kept until something it is read from changes. */
function recordsOf(s: Space, g: GoalFile): Promise<GoalRecord[]> {
  const version = `${readVersion(s)} ${todayOf(s.data)}`;
  let kept = histories.get(s);
  if (!kept) histories.set(s, kept = new Map());
  const known = kept.get(g.path);
  if (known?.version === version) return known.records;
  const records = readRecords(s, g);
  kept.set(g.path, { version, records });
  return records;
}
async function readRecords(s: Space, g: GoalFile): Promise<GoalRecord[]> {
  const { data } = s;
  const today = todayOf(data), start = await startOf(s, g);
  const out: GoalRecord[] = [];
  const raised: { key: string; time: string | null }[] = []; // key "<task> <date>": an item stands for that mark
  for (const { id, item: r, note } of written(g)) {
    if (r?.open) continue; // it has not happened
    const { at } = r ?? note!, date = at.slice(0, 10) || start, time = at.slice(11) || null;
    if (note) { out.push({ id, kind: 'note', date, time, from: 'written', author: note.author, text: note.text }); continue; }
    if (r!.task) raised.push({ key: `${r!.task} ${date}`, time });
    out.push({
      id, kind: r!.kind, date, time, from: 'written',
      text: r!.text || (r!.task && await titleOf(s, g, r!.task)) || r!.text, ...(r!.task ? await origin(s, r!.task) : {}),
    });
  }
  const seen = new Set(out.map(r => r.id));
  const add = (r: Omit<GoalRecord, 'id'>, source: string) => {
    const at = r.date + (r.time ? `T${r.time}` : '');
    let id = `${at}~${source}`;
    for (let n = 2; seen.has(id); n++) id = `${at}~${source}~${n}`;
    seen.add(id);
    out.push({ id, ...r });
  };
  type Mark = { path: string; date: string; time: string | null; title: string; occurrence?: string; by?: string | null }; // path: as a link
  const all = g.links.flatMap(l => follow(s, l) ?? []), linked = all.filter(l => !isEvent(l.path));
  const by = (o: Space, what: string, at: string) => (o === s ? null : doneBy(s, o, start, what, at));
  const done: Mark[] = [];
  const inRange = (date: string) => date >= start && date <= today;
  // Repeating tasks: a mark per completed occurrence, on the day it was done.
  const repeating = new Map<string, { t: Task; o: Space }>();
  for (const l of linked) for (const t of await ticked(l.s, start, l.path)) repeating.set(l.pre + t.path, { t, o: l.s });
  for (const [path, { t, o }] of repeating) {
    for (const x of t.ticks) {
      const date = x.at.slice(0, 10);
      if (inRange(date)) done.push({ path, date, time: x.at.slice(11) || null, title: t.title, by: await by(o, t.path, x.at), ...(x.due.slice(0, 10) === date ? {} : { occurrence: x.due }) });
    }
  }
  // Routines and calendar events: every `done` line of the week plans.
  const lines = new Set<string>(); // "<task> <date>"
  for (const [o, links] of Map.groupBy(all, l => l.s)) {
    const tests = await Promise.all(links.filter(l => !isEvent(l.path)).map(l => matcher(o, l.path))), { pre } = links[0]!;
    const events = new Map(links.filter(l => isEvent(l.path)).flatMap(l => eventsOf(o, l.path).map(p => [p, l.pre + l.path])));
    for (const p of o.data.plans.values()) {
      if (periodKind(p.period) !== 'week' || rangeOf(p.period).to < start) continue;
      const dates = weekDates(p.period);
      for (const [i, day] of WEEKDAYS.entries()) for (const l of p.days[day] ?? []) {
        if (isBad(l) || !l.done || !l.link || !inRange(dates[i]!)) continue;
        const path = linkTarget(l.what), time = /^\d{2}:\d{2}$/.test(l.done) ? l.done : null;
        if (events.has(path)) {
          const title = await titleOf(s, g, pre + path) ?? g.titles[events.get(path)!] ?? baseOf(path);
          done.push({ path: pre + path, by: await by(o, `plan/${p.period} ${l.what}`, l.done), date: dates[i]!, time, title });
          continue;
        }
        const file = tests.some(t => t(path)) ? await taskFile(o, path) : null;
        if (!file || !isRoutine(rhythmOf(file))) continue; // a one-off is done in its own file
        lines.add(`${pre}${path} ${dates[i]}`);
        done.push({ path: pre + path, by: await by(o, `plan/${p.period} ${l.what}`, l.done), date: dates[i]!, time, title: file.title });
      }
    }
  }
  // Done tasks, live and archived, each once; a sub-task closed with its parent is not counted beside it.
  const closed = new Map<string, DoneTask & { o: Space }>();
  for (const l of linked) for (const d of await completed(l.s, start, today, l.path)) closed.set(l.pre + d.task.path, { ...d, o: l.s });
  for (const [path, { task: t, stamp, o }] of closed) {
    const date = stamp.slice(0, 10);
    // The end of a repeating task is its last occurrence, which has a tick.
    if (closed.get(dirOf(path))?.stamp === stamp || lines.has(`${path} ${date}`) || t.ticks.some(x => x.due === t.due)) continue;
    done.push({ path, date, time: stamp.slice(11, 16) || null, title: t.title, by: await by(o, t.path, stamp) });
  }
  for (const r of raised) { // each item stands for one mark of that day: the one of its time, if there are more
    const same = done.filter(d => `${d.path} ${d.date}` === r.key), hit = same.find(d => d.time === r.time) ?? same[0];
    if (hit) done.splice(done.indexOf(hit), 1);
  }
  for (const d of done) {
    const from = await origin(s, d.path);
    add({ kind: 'progress', date: d.date, time: d.time, text: d.title, from: from.event ? 'event' : 'task', ...from, ...(d.occurrence ? { occurrence: d.occurrence } : {}), ...(d.by ? { by: d.by } : {}) }, d.path);
  }
  // A result of a goal for this one is progress here: one step, it goes no further up.
  for (const x of goalsFor(data, g.path)) {
    for (const { id, item: r } of written(x)) {
      const date = r?.at.slice(0, 10) ?? '';
      if (r?.kind !== 'result' || r.open || !inRange(date)) continue;
      const text = r.text || (r.task && await titleOf(s, x, r.task)) || '';
      const period = periodsWith(data, x.path).findLast(p => rangeOf(p).from <= date && date <= rangeOf(p).to);
      const ref = refOf(data, x);
      add({ kind: 'progress', date, time: r.at.slice(11) || null, text: text ? `${x.title}: ${text}` : x.title, from: 'goal', goal: period ? { ...ref, period, label: periodLabel(period, today) } : ref }, `${x.path}@${id}`);
    }
  }
  return out.sort(inTime); // stable: those of the same time keep the file's order
}

const isMark = (r: GoalRecord): boolean => r.kind !== 'note';
const count = (list: GoalRecord[]): MarkCount => ({ progress: list.filter(r => r.kind === 'progress').length, result: list.filter(r => r.kind === 'result').length });

/** A life goal's season: its marks by the goal they came from, and the goals in focus for it without any. */
function seasonOf(data: SpaceData, g: GoalFile, season: string, marks: GoalRecord[]): GoalCard['season'] {
  const by = Map.groupBy(marks, r => r.goal?.id ?? null), today = todayOf(data);
  const group = ([id, list]: [string | null, GoalRecord[]]) => ({ goal: id ? refOf(data, data.goals.get(id)!) : null, marks: list });
  // Also one chosen for a period still ahead: the role is not left alone.
  const inFocus = (x: GoalFile) => { const last = periodsWith(data, x.path).at(-1); return !!last && (rangeOf(last).to >= today || isShown(data, x.path, periodOf(periodKind(last)!, today))); };
  return {
    period: season, label: periodLabel(season, today), groups: [...by].map(group),
    quiet: goalsFor(data, g.path).filter(x => !by.has(x.path) && inFocus(x)).map(x => refOf(data, x)),
  };
}

/** day: for a life goal, a day of the season to show. */
async function cardOf(s: Space, g: GoalFile, period: string | null, from: string | null, day?: string): Promise<GoalCard> {
  const { data } = s;
  const today = todayOf(data);
  const season = period === 'life' ? periodOf('season', day && day < today ? day : today) : null;
  const range = period ? rangeOf(season ?? period) : { from: today, to: today };
  const marks = (await recordsOf(s, g)).filter(isMark);
  const before = marks.filter(r => r.date < range.from), within = marks.filter(r => r.date >= range.from && r.date <= range.to);
  let lastMove: GoalCard['lastMove'] = null;
  if (range.from <= today && today <= range.to) {
    const last = marks.at(-1);
    let best: GoalRecord | undefined = last;
    for (const x of goalsFor(data, g.path)) {
      const r = (await recordsOf(s, x)).filter(isMark).at(-1);
      if (r && (!best || r.date > best.date || (r.date === best.date && !!r.time && !!best.time && r.time > best.time))) { best = r; lastMove = { goal: refOf(data, x), date: r.date }; }
    }
  }
  return {
    space: s.id, id: g.path, title: g.title, for: servedBy(data, g),
    carried: from ? { period: from, label: periodLabel(from, today) } : null,
    before: { ...count(before), from: before[0]?.date ?? null, to: before.at(-1)?.date ?? null },
    marks: within, after: count(marks.filter(r => r.date > range.to)), lastMove, ...(season ? { season: seasonOf(data, g, season, within)! } : {}),
  };
}

const ownGoals = (data: SpaceData, period: string): number => focusOf(data, planOf(data, period)).own.length;

/** The period of a scale that holds now: the current one once it has a goal of its own; until then the last one
 * that had (a review may still be ahead), unless the choosing was finished without any. Weeks: four back at most. */
function standing(data: SpaceData, kind: PeriodKind): string | null {
  const now = periodOf(kind, todayOf(data));
  if (ownGoals(data, now)) return now;
  if (kind === 'life') return null;
  const since = kind === 'week' ? ymd(addDays(fromYmd(rangeOf(now).from), -28)) : '';
  const past = [...data.plans.values()].filter(p => periodKind(p.period) === kind && rangeOf(p.period).to < rangeOf(now).from && rangeOf(p.period).from >= since)
    .sort((a, b) => rangeOf(b.period).to.localeCompare(rangeOf(a.period).to));
  for (const p of [planOf(data, now), ...past]) {
    if (ownGoals(data, p.period)) return p.period;
    if (p.planned) return null;
  }
  return null;
}

/** The periods worth opening: see GoalsPage.tabs. */
export function tabsOf(data: SpaceData): GoalTab[] {
  const today = todayOf(data);
  return scalesOf(data).flatMap(kind => {
    const at = standing(data, kind);
    const ahead = kind === 'life' ? [] : [...data.plans.keys()].filter(p => periodKind(p) === kind && rangeOf(p).from > today && ownGoals(data, p))
      .sort((a, b) => rangeOf(a).from.localeCompare(rangeOf(b).from));
    return [...(at ? [at] : []), ...ahead].map(period => ({ period, kind, label: periodLabel(period, today), count: ownGoals(data, period) }));
  });
}

/** The period the page opens with: see GET /api/goals/:space. */
export function openingPeriod(data: SpaceData, tab: unknown): string {
  const tabs = tabsOf(data);
  return (tabs.find(t => t.kind === tab) ?? tabs[0])?.period ?? askedPeriod(data, null, null);
}

export const goalLinks = (data: SpaceData): GoalLinks[] =>
  [...data.goals.values()].sort((a, b) => a.title.localeCompare(b.title)).map(g => ({ ...refOf(data, g), links: g.links }));

const datesOf = (period: string) => (period === 'life' ? null : rangeOf(period));

/** A period with its goals and their marks. day: see cardOf. */
export async function periodOut(s: Space, period: string, day?: string): Promise<GoalPeriod> {
  const p = planOf(s.data, period), f = focusOf(s.data, p);
  const cards = [...f.own.map(path => ({ path, from: null })), ...f.carried];
  return {
    period, kind: periodKind(period)!, label: periodLabel(period, todayOf(s.data)), dates: datesOf(period), planned: p.planned, review: p.review,
    goals: await Promise.all(cards.map(c => cardOf(s, s.data.goals.get(c.path)!, period, c.from, day))),
  };
}

export async function goalsPage(s: Space, period: string): Promise<GoalsPage> {
  const { data } = s;
  const today = todayOf(data), scales = scalesOf(data), kind = periodKind(period)!, range = rangeOf(period);
  const when = range.to < today ? 'past' : range.from > today ? 'future' : 'current';
  const day = when === 'current' ? today : range.to; // the larger periods a past or future one ends in
  const larger = scales.filter(k => PERIOD_KINDS.indexOf(k) > PERIOD_KINDS.indexOf(kind)).map(k => periodOf(k, day));
  const periods = await Promise.all([period, ...larger].map(p => periodOut(s, p, day)));
  const shown = new Set(periods[0]!.goals.map(g => g.id));
  const now = periodOf(kind, today);
  const lastEnd = (g: GoalFile): string => { const p = periodsWith(data, g.path).at(-1); return p ? rangeOf(p).to : ''; };
  return {
    space: s.id, today, scales: data.space.goals, scale: kind, previous: shiftPeriod(period, -1), next: shiftPeriod(period, 1), when, periods, tabs: tabsOf(data),
    start: when === 'past' && standing(data, kind) === period ? { period: now, label: periodLabel(now, today) } : null,
    earlier: [...data.goals.values()].filter(g => !shown.has(g.path) && [kind, null].includes(scaleOf(data, g.path)))
      .sort((a, b) => lastEnd(b).localeCompare(lastEnd(a)) || a.title.localeCompare(b.title)).map(g => refOf(data, g)),
    all: [...data.goals.values()].sort((a, b) => a.title.localeCompare(b.title)).map(g => refOf(data, g)),
  };
}

/** Was the event marked done, on any of its days? */
const ticks = (data: SpaceData, path: string): boolean =>
  [...data.plans.values()].some(p => Object.values(p.days).flat().some(l => !!l && !isBad(l) && !!l.done && l.link && linkTarget(l.what) === path));

/** An open goal. asked: the period its line shows (one of its scale), default the current one or its last;
 * me: the signed-in person's name, whose notes they may change. */
export async function goalOut(s: Space, ref: string, me: string, asked?: string): Promise<GoalDetail> {
  const { data } = s;
  const g = findGoal(data, ref);
  const today = todayOf(data), scale = scaleOf(data, g.path);
  const period = asked && periodKind(asked) === scale ? asked : currentPeriod(data, g.path);
  const from = period ? focusOf(data, planOf(data, period)).carried.find(c => c.path === g.path)?.from ?? null : null;
  const records = await recordsOf(s, g), marks = records.filter(isMark);
  const history: GoalDetail['history'] = [];
  const by = scale === 'life' ? 'season' : scale ?? 'month'; // life has no periods of its own
  for (const r of records.toReversed()) {
    const p = periodOf(by, r.date);
    if (history.at(-1)?.period !== p) history.push({ period: p, label: periodLabel(p, today), records: [] });
    history.at(-1)!.records.push(r.from === 'written' && isOwn(data, r.author, me) ? { ...r, own: true } : r);
  }
  const links = await Promise.all(g.links.map(async (ref): Promise<GoalDetail['links'][number]> => {
    const at = follow(s, ref), { space, path } = splitRef(ref), l = { path: ref, ...(space ? { space } : {}) }, title = g.titles[ref] ?? baseOf(path), e = at?.s.data.events.get(path);
    if (!at) return { ...l, kind: 'missing', title, done: false };
    if (e) return { ...l, kind: 'event', title: e.title, done: !e.repeat && ticks(at.s.data, path) };
    if (isEvent(path)) return { ...l, kind: 'missing', title, done: false };
    const project = projectAt(at.s.data, path), t = project ? null : await taskFile(s, ref), home = archivedPath(path)?.home;
    if (project) return { ...l, kind: 'project', title: project.title, done: false };
    if (t) return { ...l, kind: 'task', title: t.title, done: !!t.done };
    if (home && await projectOfHome(at.s, `${home}/x`) === home) return { ...l, kind: 'project', title, done: true };
    return { ...l, kind: 'missing', title, done: false };
  }));
  const now = scale && periodOf(scale, today);
  const results = [...written(g).flatMap(x => (x.item?.open ? [{ id: x.id, text: x.item.text, date: null }] : [])),
    ...records.filter(r => r.kind === 'result').toReversed().map(r => ({ id: r.id, text: r.text, date: r.date }))];
  return {
    ...await cardOf(s, g, period, from), vision: g.vision, results, scale, period, label: period && periodLabel(period, today), dates: period ? datesOf(period) : null,
    focus: !!period && (isShown(data, g.path, now!) || rangeOf(currentPeriod(data, g.path)!).to >= today),
    total: { ...count(marks), since: marks[0]?.date ?? null }, history, links, movedBy: goalsFor(data, g.path).map(x => refOf(data, x)),
  };
}

// ---------- changes ----------
/** A goal's fields as the API gives them (text limits checked there). */
export interface GoalPatch { title?: string; for?: string[]; links?: string[]; vision?: string | null }

/** Links to other Spaces and to calendar events are written with the title they lead to now, or else the last one known. */
async function write(tx: Tx, g: GoalFile): Promise<void> {
  const titles: Record<string, string> = {};
  for (const l of g.links) {
    if (!keepsTitle(l)) continue;
    const at = follow(tx.s, l), title = (at && projectAt(at.s.data, at.path)?.title) ?? await titleOf(tx.s, g, l);
    if (title) titles[l] = title;
  }
  await tx.write(`${g.path}.yaml`, serializeGoal({ ...g, titles }));
}

const onDisk = (s: Space, file: string): Promise<boolean> => fs.access(s.abs(file)).then(() => true, () => false);
/** A link as the file has it; refused when it leads nowhere, unless the goal has it already. */
async function checkedLink(tx: Tx, data: SpaceData, g: GoalFile, x: string): Promise<string> {
  const asked = x.trim().replace(/^\[\[(.*?)(\|.*)?\]\]$/, '$1').trim(), ref = splitRef(asked);
  const l = ref.space === tx.s.id ? ref.path : asked;
  if (g.links.includes(l)) return l;
  const at = follow(tx.s, l);
  if (!at) fail(400, data.space.members.length === 1 ? `No such Space, or you are not in it: ${ref.space}` : `Only a goal in a Space of one person can link to another Space (${x}): the others here may not see it`);
  const { s, path } = at!, d = s === tx.s ? data : s.data;
  const known = d.events.has(path) || !!taskAt(d, path) || !!projectAt(d, path) || (!!archivedPath(path) && (await onDisk(s, `${path}.yaml`) || await onDisk(s, `${path}/project.yaml`)));
  return known ? l : fail(400, `No such task, project or event in ${s === tx.s ? 'this Space' : s.id}: ${x} (a link is its path, like projects/home/fix-the-sink; in another Space <space>:<path>)`);
}

/** `for` and `links` as a file holds them: they exist, and no goal serves itself through others. */
async function checked(tx: Tx, data: SpaceData, g: GoalFile, patch: GoalPatch): Promise<void> {
  if (patch.for) {
    g.for = [...new Set(patch.for.map(x => goalName(findGoal(data, x).path)))];
    const seen = new Set<string>();
    const walk = (names: string[]) => {
      for (const n of names) {
        if (goalPath(n) === g.path) fail(400, `"${g.title}" would be for itself: one of the goals it is for is for it`);
        if (!seen.has(n)) { seen.add(n); walk(data.goals.get(goalPath(n))?.for ?? []); }
      }
    };
    walk(g.for);
  }
  if (patch.links) {
    const out: string[] = [];
    for (const x of patch.links) out.push(await checkedLink(tx, data, g, x));
    g.links = [...new Set(out)];
  }
}

/** Change a plan file besides the one an op works on, from what is on the disk now. */
async function editPlan(tx: Tx, data: SpaceData, period: string, now: string, fn: (p: PlanFile) => void): Promise<void> {
  const text = await tx.read(planPath(period));
  const p = text === null ? emptyPlan(period) : parsePlan(text, period, lineContext(data.space));
  fn(p);
  await tx.write(planPath(period), serializePlan(p, now));
}

/** Goals are chosen for a period that has not ended, of a scale in use; what is past does not change. */
function openPeriod(data: SpaceData, period: string): PeriodKind {
  const kind = periodKind(askedPeriod(data, period, null))!;
  if (rangeOf(period).to < todayOf(data)) fail(400, `${period} has ended: its goals stay as they were (its notes can still be written)`);
  return kind;
}

/** A new goal, in focus in `period`. */
export async function createGoal(tx: Tx, data: SpaceData, f: GoalPatch & { title: string }, period: string, now: string): Promise<string> {
  openPeriod(data, period);
  const g: GoalFile = { path: '', title: f.title, for: [], links: [], titles: {}, vision: f.vision || null, items: [], comments: [], extra: {} };
  await checked(tx, data, g, f);
  g.path = `${GOALS}/${await tx.freeSlug(GOALS, slugify(f.title, 'goal'))}`;
  await write(tx, g);
  await editPlan(tx, data, period, now, p => { p.goals.push(goalName(g.path)); });
  return g.path;
}

/** Point every `for:` and `goals:` list that names a goal at its new name, or drop it (null). */
async function rename(tx: Tx, data: SpaceData, from: string, to: string | null, now: string): Promise<void> {
  const change = (list: string[]) => list.flatMap(n => (n !== goalName(from) ? [n] : to ? [goalName(to)] : []));
  for (const x of goalsFor(data, from)) {
    const text = await tx.read(`${x.path}.yaml`);
    if (text === null) continue;
    const g = parseGoal(text, x.path);
    await write(tx, { ...g, for: change(g.for) });
  }
  for (const period of periodsWith(data, from)) await editPlan(tx, data, period, now, p => { p.goals = change(p.goals); });
}

export async function updateGoal(tx: Tx, data: SpaceData, ref: string, patch: GoalPatch, now: string): Promise<string> {
  const old = findGoal(data, ref);
  const g: GoalFile = structuredClone(old);
  if (patch.title !== undefined) g.title = patch.title;
  if (patch.vision !== undefined) g.vision = patch.vision || null;
  await checked(tx, data, g, patch);
  if (slugify(g.title, 'goal') === slugify(old.title, 'goal')) { await write(tx, g); return old.path; }
  const to = `${GOALS}/${await tx.freeSlug(GOALS, slugify(g.title, 'goal'), goalName(old.path))}`;
  await write(tx, g);
  if (to !== old.path) { await tx.move(old.path, to); await rename(tx, data, old.path, to, now); }
  return to;
}

export async function deleteGoal(tx: Tx, data: SpaceData, ref: string, now: string): Promise<string> {
  const { path } = findGoal(data, ref);
  await tx.remove(`${path}.yaml`);
  await rename(tx, data, path, null, now);
  return path;
}

/** Link a task made in this change to a goal. */
export async function linkTask(tx: Tx, data: SpaceData, ref: string, task: string): Promise<void> {
  const g = findGoal(data, ref);
  await write(tx, { ...g, links: [...g.links, task] });
}

// ---------- links from other Spaces ----------
/** Point the links and raised marks of a Space's goals at new paths, as a commit of its own. */
async function repoint(s: Space, moves: Move[], message: string): Promise<void> {
  const next = (text: string) => moves.reduce((t, m) => rewriteLinks(t, m.from, m.to), text);
  const hit = (g: GoalFile) => [...g.links.map(l => `[[${l}]]`), ...g.items.map(i => `[[${i.task ?? ''}]]${i.text}`), ...g.comments.map(c => c.text)].some(t => next(t) !== t);
  if (![...s.data.goals.values()].some(hit)) return;
  await s.change(message, null, async (tx, data) => {
    for (const { path } of [...data.goals.values()].filter(hit)) {
      const text = await tx.read(`${path}.yaml`);
      if (text !== null) await write(tx, parseGoal(next(text), path));
    }
  });
}

/** Let the server's Spaces know each other: goals of a Space of one person may link to the others
 * (cross.ts), and their links follow what moves there. */
export function connectSpaces(spaces: Space[]): void {
  for (const o of spaces) {
    o.others = spaces;
    o.onMoved = async moves => {
      for (const s of spaces) if (reach(s, o.id)) await repoint(s, moves.map(m => ({ from: `${o.id}:${m.from}`, to: `${o.id}:${m.to}` })), `Goals: links follow a move in ${o.id}`);
    };
  }
}

/** After a task moved to another Space: the goals that may link to its new place follow it. The others keep
 * their link, which leads nowhere: a shared Space never learns a private place. */
export async function followToSpace(from: Space, old: string, to: Space, path: string): Promise<void> {
  for (const s of from.others) {
    if ((s === from || reach(s, from.id)) && (s === to || reach(s, to.id))) await repoint(s, [{ from: refTo(s.id, from.id, old), to: refTo(s.id, to.id, path) }], `Goals: links follow a task to ${to.id}`);
  }
}

/** focus, unfocus, keep_all (shared/types.ts, PlanOp) on the plan file `p` that applyPlanOps is changing. */
export async function applyGoalOp(tx: Tx, data: SpaceData, p: PlanFile, op: PlanOp, now: string): Promise<void> {
  const kind = openPeriod(data, p.period);
  if (op.op === 'keep_all') { p.goals.push(...focusOf(data, p).carried.map(c => goalName(c.path))); return; }
  const g = findGoal(data, op.goal ?? fail(400, 'goal is required')), name = goalName(g.path);
  const at = p.goals.indexOf(name);
  if (op.op === 'unfocus') {
    if (at < 0) {
      const from = focusOf(data, p).carried.find(c => c.path === g.path)?.from;
      fail(from ? 400 : 404, from ? `"${g.title}" is not kept in ${p.period} yet, only carried from ${from}: set planned, and the goals not kept leave` : `"${g.title}" is not in focus in ${p.period}`);
    }
    p.goals.splice(at, 1);
    return;
  }
  const scale = scaleOf(data, g.path);
  if (at < 0 && scale && scale !== kind) { // a goal has one scale
    if (!op.rescale) fail(400, `"${g.title}" is a goal of the scale "${scale}": to move it to "${kind}", give rescale: true (a smaller piece of it is a new goal that is for it)`);
    for (const x of periodsWith(data, g.path)) if (periodKind(x) !== kind && rangeOf(x).to >= todayOf(data)) await editPlan(tx, data, x, now, q => { q.goals = q.goals.filter(n => n !== name); });
  }
  if (at >= 0 && typeof op.index !== 'number') return;
  if (at >= 0) p.goals.splice(at, 1);
  p.goals.splice(typeof op.index === 'number' ? Math.max(0, Math.min(op.index, p.goals.length)) : p.goals.length, 0, name);
}

// ---------- changes of records ----------
/** A note's writer may change it; in a Space of one person every note is theirs. */
const isOwn = (data: SpaceData, author: string | undefined, me: string): boolean => !author || author === me || data.space.members.length === 1;

/** When something happened: a day, or a day with a time; never later than now. */
function pastStamp(at: string, now: string): string {
  if (at === 'now') return now;
  const v = normStamp(at);
  if (!v || ymd(fromYmd(v)) !== v.slice(0, 10)) return fail(400, 'the date must be YYYY-MM-DD, or YYYY-MM-DD HH:MM');
  return v > now ? fail(400, `${v} is not past yet: a goal's history holds what has happened`) : v;
}
const sorted = (list: TaskComment[]): TaskComment[] => list.toSorted((a, b) => a.at.localeCompare(b.at));
const words = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase();
const openResult = (g: GoalFile, text: string): GoalItem | undefined => g.items.find(i => i.open && words(i.text) === words(text));

/** Write a goal after a change of its items and notes. An open result is found by its words, so they are its own. */
async function saveRecords(tx: Tx, g: GoalFile): Promise<string> {
  for (const i of g.items) if (i.open && g.items.some(x => x !== i && x.open && words(x.text) === words(i.text))) fail(400, `"${i.text}" is among the results already`);
  await write(tx, { ...g, items: sortedItems(g.items), comments: sorted(g.comments) });
  return g.path;
}

type Mark = { text?: string | undefined; /** null: a result not reached yet */ at?: string | null | undefined };
/** Record something that happened, or name a result in advance. A result with the words of an open one is that one,
 * reached. raise: the id of a record that came from a task, to stand as this mark. */
export async function addMark(tx: Tx, data: SpaceData, ref: string, m: Mark & { author: string; kind: MarkKind; raise?: string | undefined }, now: string): Promise<string> {
  const g = structuredClone(findGoal(data, ref)), open = m.at === null;
  if (open && (m.kind !== 'result' || m.raise)) fail(400, 'only a result can be named in advance: progress and notes say what has happened');
  let at = m.at ? pastStamp(m.at, now) : now, task: string | null = null, { text } = m;
  if (m.raise) {
    const r = (await recordsOf(tx.s, g)).find(x => x.id === m.raise && (x.task || x.event) && x.from !== 'written') ?? fail(404, 'No such record of a task or an event in this goal');
    if (m.kind === 'note') fail(400, 'the mark of a task or an event can be raised to a result, not made a note');
    const from = (r.task ?? r.event)!;
    ({ task, at, text } = { task: refTo(tx.s.id, from.space ?? tx.s.id, from.id), at: r.date + (r.time ? ` ${r.time}` : ''), text: text || r.text });
  }
  if (!text) return fail(400, 'text is required: what happened');
  if (m.kind === 'note') g.comments.push({ author: m.author, at, text: text.trim() });
  else {
    const met = m.kind === 'result' && !open ? openResult(g, text) : undefined;
    if (met) Object.assign(met, { at, open: false, task });
    else g.items.push({ at: open ? '' : at, kind: m.kind, open, task, text: text.trim() });
  }
  return saveRecords(tx, g);
}

/** A written record by its id, an open result also by its words alone. */
function ownRecord(data: SpaceData, g: GoalFile, record: string, me: string): Written {
  const all = written(g), x = all.find(w => w.id === record) ?? all.find(w => w.item && w.item === openResult(g, record.replace(/^☆\s*/, '')));
  if (!x) return fail(record.includes('~') ? 400 : 404, /~([^\s:/]+:)?(projects|inbox|archive|sources)\//.test(record) ? 'This record comes from a task or an event: change it there, or raise it to a result' : record.includes(`~${GOALS}/`) ? 'This record comes from another goal: change it there' : `No such record: ${record}`);
  if (x.note && !isOwn(data, x.note.author, me)) fail(403, `Only ${x.note.author} can change this record`);
  return x;
}

export async function editMark(tx: Tx, data: SpaceData, ref: string, record: string, patch: Mark & { kind?: MarkKind | undefined }, me: string, now: string): Promise<string> {
  const g = structuredClone(findGoal(data, ref)), { item, note } = ownRecord(data, g, record, me);
  const kind = patch.kind ?? item?.kind ?? 'note', text = (patch.text ?? (item ?? note!).text).trim(), open = patch.at === null || (!!item?.open && patch.at === undefined);
  if (open && kind !== 'result') fail(400, 'only a result can be not reached yet: give the date it happened');
  let { at } = item ?? note!;
  if (open) at = '';
  else if (patch.at) { const to = pastStamp(patch.at, now); if (to !== at.slice(0, 10)) at = to; } // the same day keeps its time
  if (kind === 'note') {
    if (item) { g.items.splice(g.items.indexOf(item), 1); g.comments.push({ author: me, at, text }); }
    else Object.assign(note!, { at, text });
  } else {
    const next: GoalItem = { at, kind, open, task: open ? null : item?.task ?? null, text };
    if (item) Object.assign(item, next);
    else { g.comments.splice(g.comments.indexOf(note!), 1); g.items.push(next); }
  }
  return saveRecords(tx, g);
}

export async function removeMark(tx: Tx, data: SpaceData, ref: string, record: string, me: string): Promise<string> {
  const g = structuredClone(findGoal(data, ref)), { item, note } = ownRecord(data, g, record, me);
  if (item) g.items.splice(g.items.indexOf(item), 1); else g.comments.splice(g.comments.indexOf(note!), 1);
  return saveRecords(tx, g);
}
