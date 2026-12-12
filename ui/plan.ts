// The Plan of a Space: a plain list (the write path, not a calendar). What repeats or is scheduled,
// per person, with its rule in words, the next date and how long it is planned for; below, the
// exceptions in this and next week's plan files (skipped, moved, added). Editing is in the task
// details, through the Secretary or MCP; the Week board shows the result.
import { S, spaceOf, memberName, named, tkey, enc, dateTone, fmtDate, todayStr } from './core.ts';
import { esc } from './markup.ts';
import { icon } from './icons.ts';
import { group } from './views.ts';
import { fromYmd, ymd, addDays, WD_SHORT } from '../shared/dates.ts';
import { isBad, linkTarget } from '../shared/lines.ts';
import { weekOf, weekDates, WEEKDAYS } from '../shared/rhythm.ts';
import { familyIds } from '../shared/boards.ts';
import type { Task } from '../shared/types.ts';
import type { PlanLine } from '../shared/lines.ts';

const days = (a: string, b: string) => Math.round((fromYmd(b).getTime() - fromYmd(a).getTime()) / 864e5);

/** Does the item repeat or keep a schedule (what the Plan lists)? */
export const isPlanned = (t: Task): boolean => !t.done && !!(t.due?.recurring || (t.at && /^every/i.test(t.at)) || t.cadence || t.aim || t.until);

/** The rule in words: "every mon → due Thu", "every sat 09:30", "about weekly", "5x/week". */
export function ruleOf(t: Task): string {
  const parts: string[] = [];
  if (t.at) parts.push(t.at);
  if (t.due?.recurring) {
    const start = t.due.date.slice(0, 10);
    const gap = t.deadline ? days(start, t.deadline) : null;
    parts.push(t.due.string + (gap === null ? '' : gap === 0 ? ', due the same day' : ` → due ${WD_SHORT[fromYmd(t.deadline!).getDay()]}${gap > 6 ? ` (+${gap}d)` : ''}`));
  }
  if (t.cadence) parts.push(`about ${t.cadence}`);
  if (t.aim) parts.push(t.aim);
  return parts.join(' · ') || 'until a date';
}

export function viewPlan(space: string): string {
  const sp = spaceOf(space);
  if (!sp) return `<div class="empty"><div class="big">Space not found</div></div>`;
  const ids = familyIds(space, S.spaces); // and the Spaces its family board shows
  const items = S.tasks.filter(t => ids.includes(t.space) && isPlanned(t));
  S.listKeys = [];
  const shared = sp.members.length > 1;
  const row = (t: Task) => {
    S.listKeys.push(tkey(t));
    const next = t.due?.date ?? null;
    const other = t.space !== space ? ` <span class="faint">· ${esc(spaceOf(t.space)?.name)}</span>` : '';
    return `<li class="task plan-row" data-key="${esc(tkey(t))}"><div class="t-body" data-action="open">
      <div class="t-title">${esc(t.name || t.title)}${other}</div>
      <div class="t-meta"><span class="chip">${icon.repeat(12)}${esc(ruleOf(t))}</span>
        ${next ? `<span class="chip d-${dateTone(next.slice(0, 10))}">${icon.calendar(12)}${next.slice(0, 10) < todayStr() ? 'since' : 'next'} ${esc(fmtDate(next))}</span>` : ''}
        ${t.deadline && !t.due?.recurring ? `<span class="chip">${icon.target(12)}${esc(fmtDate(t.deadline))}</span>` : ''}
        <span class="chip${t.until ? ` d-${dateTone(t.until) === 'overdue' ? 'overdue' : 'later'}` : ' faint'}">${t.until ? `until ${esc(fmtDate(t.until))}` : 'no end'}</span></div></div></li>`;
  };
  // per person (shared Spaces): each named person; everyone / not decided under All
  const cols = shared ? [...sp.members.map(m => ({ key: m.email, name: m.name })), { key: '', name: 'All' }] : [{ key: '', name: '' }];
  let html = `<div class="view-head"><div style="flex:1"><h1>Plan</h1><div class="view-sub">${esc(sp.name)}: what repeats and when. Change an item in its details; ask the Secretary for one-week changes.</div></div>
    <a class="btn small outline" href="#/week?space=${enc(space)}">Week</a></div>`;
  for (const c of cols) {
    const mine = items.filter(t => (c.key ? named(t).includes(c.key) : !named(t).length)).sort((a, b) => (a.due?.date ?? '9').localeCompare(b.due?.date ?? '9') || a.title.localeCompare(b.title));
    if (!mine.length) continue;
    const body = `<ul class="tasks">${mine.map(row).join('')}</ul>`;
    html += c.name ? group(`g:plan-${space}-${c.key || 'all'}`, esc(c.name), body, { count: mine.length }) : body;
  }
  if (!items.length) html += `<div class="empty"><div class="big">Nothing repeats here yet</div><div class="faint">Give a task a repeating date (and a deadline), a fixed time like "every sat", or "planned until".</div></div>`;

  // this and next week's exceptions: the day lines of the plan files
  const t0 = todayStr();
  const titleOf = (l: PlanLine, sid: string): string => {
    if (!l.link) return l.what;
    const target = linkTarget(l.what);
    const st = spaceOf(sid);
    return S.tasks.find(t => t.space === sid && t.id === target)?.title ?? st?.events.find(e => e.path === target)?.title ?? st?.messages.find(m => m.id === target)?.title ?? l.what;
  };
  for (const week of [weekOf(t0), weekOf(ymd(addDays(fromYmd(t0), 7)))]) {
    const dates = weekDates(week);
    const lines: string[] = [];
    for (const sid of ids) {
      const plan = spaceOf(sid)?.plans.find(p => p.period === week);
      WEEKDAYS.forEach((d, i) => {
        for (const l of plan?.days[d] || []) {
          if (isBad(l)) { lines.push(`<li class="plan-line"><span class="pl-day">${esc(WD_SHORT[fromYmd(dates[i]!).getDay()])} ${fromYmd(dates[i]!).getDate()}</span><span class="d-overdue">${esc(l.raw)} — ${esc(l.bad)}</span></li>`); continue; }
          const flags = [l.skipped !== null ? `skipped${l.skipped ? ': ' + l.skipped : ''}` : '', l.at ? '@' + l.at : '', l.who.length ? l.who.map(w => '+' + (w.includes('@') ? memberName(sid, w) : w)).join(' ') : '', l.done ? 'done ' + l.done : '', l.note ? '— ' + l.note : ''].filter(Boolean);
          lines.push(`<li class="plan-line${l.skipped !== null ? ' skipped' : ''}"><span class="pl-day">${esc(WD_SHORT[fromYmd(dates[i]!).getDay()])} ${fromYmd(dates[i]!).getDate()}</span><span class="pl-what">${esc(titleOf(l, sid))}</span><span class="faint">${esc(flags.join(' · '))}</span></li>`);
        }
      });
    }
    if (lines.length) html += group(`g:plan-x-${week}`, week === weekOf(t0) ? 'This week: changes' : 'Next week: changes', `<ul class="plan-lines">${lines.join('')}</ul>`, { count: lines.length });
  }
  return html;
}
