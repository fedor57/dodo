// Goals: everything the Goals page does, so that a whole review can be held in a conversation.
import { enc, q } from '../context.ts';
import { REQUEST, S, STR_OR_NULL } from '../schema.ts';
import { dateIn, dateOut, fail, prune } from '../shapes.ts';
import { refTo } from '../../shared/ids.ts';
import { GOAL_OPS, MARK_KINDS } from '../../shared/types.ts';
import type { GoalCard, GoalDetail, GoalPeriod, GoalRecord, GoalRef, MarkKind, PlanOp } from '../../shared/types.ts';
import type { McpContext } from '../context.ts';
import type { RequestArg, Tool } from '../schema.ts';

const SPACE = S('string', 'Space id. Only a Space that lists goal scales in dodo_overview has goals.');
const GOAL = S('string', 'The goal\'s id: "goals/<name>".');
const SCALE = S('string', 'week, month, season, year or life: its current period.');
const PERIOD = S('string', 'Instead of scale, a period by its id, as the answers give it: "2027-01-W1" (a week, named by its Sunday), "2027-01", "2027-winter", "2027", "life".');

const refOut = (r: GoalRef) => prune({ id: r.id, title: r.title, period: r.period, label: r.label });
const recordOut = (r: GoalRecord) => prune({
  record: r.id, date: r.time ? `${r.date} ${r.time}` : r.date, kind: r.kind, text: r.text, occurrence: dateOut(r.occurrence),
  from: r.from === 'written' ? undefined : r.from === 'goal' ? `a result of ${r.goal?.id}${r.goal?.label ? ` (${r.goal.label})` : ''}` : undefined,
  task: r.task && refTo('', r.task.space ?? '', r.task.id), project: r.task?.project, event: r.event && refTo('', r.event.space ?? '', r.event.id), by: r.author ?? r.by,
});
const datesOut = (d: { from: string; to: string } | null) => (d ? `${d.from} to ${d.to}` : undefined);
const cardOut = (g: GoalCard) => prune({
  id: g.id, title: g.title, for: g.for.map(refOut), carried_from: g.carried ? `${g.carried.period} (${g.carried.label}): not kept in this period yet` : undefined,
  before: g.before.progress + g.before.result ? { progress: g.before.progress, results: g.before.result, dates: `${g.before.from} to ${g.before.to}` } : undefined,
  [g.season ? 'in_season' : 'in_period']: { ...(g.season ? { season: g.season.period } : {}), progress: g.marks.filter(r => r.kind === 'progress').length, results: g.marks.filter(r => r.kind === 'result').length },
  marks: g.season ? undefined : g.marks.map(recordOut),
  after_period: g.after.progress + g.after.result ? { progress: g.after.progress, results: g.after.result } : undefined,
  by_goal: g.season?.groups.map(x => ({ goal: x.goal ? refOut(x.goal) : 'recorded in this goal, or its own tasks', marks: x.marks.map(recordOut) })),
  in_focus_without_results: g.season?.quiet.map(refOut), last_move: g.lastMove ? `${g.lastMove.date}: ${g.lastMove.goal.title} (${g.lastMove.goal.id})` : undefined,
});
const periodOut = (p: GoalPeriod) => prune({
  period: p.period, label: p.label, scale: p.kind, dates: datesOut(p.dates), planned: p.planned ?? (p.kind === 'life' ? undefined : 'not yet: the goals of the last period are shown as carried'),
  goals: p.goals.map(cardOut), notes_on_period: p.review,
});
function detailOut(g: GoalDetail) {
  return prune({
    ...cardOut(g), marks: undefined, in_period: undefined, in_season: undefined, by_goal: undefined, scale: g.scale, period: g.period, label: g.label, dates: datesOut(g.dates), in_focus: g.focus,
    total: prune({ progress: g.total.progress, results: g.total.result, since: g.total.since }), vision: g.vision,
    results: g.results.map(r => prune({ record: r.id, text: r.text, reached: !!r.date, date: r.date })),
    links: g.links.map(l => prune({ id: l.path, kind: l.kind, title: l.title, done: l.done || undefined })), moved_by: g.movedBy.map(refOut),
    history: g.history.map(h => ({ period: h.period, label: h.label, records: h.records.map(recordOut) })),
  });
}

type Asked = { space: string; scale?: string; period?: string };
type PlanArgs = Asked & RequestArg & { ops: (Omit<PlanOp, 'review'> & { notes?: string | null })[]; message?: string; dry_run?: boolean };

export function goalTools({ api, spaceFor, withRequest }: McpContext): Tool[] {
  const url = async (space: string, goal: string): Promise<`/api/goals/${string}/${string}`> => {
    const id = String(goal || fail('goal is required: its id is in dodo_goals_get')).trim();
    return `/api/goals/${q((await spaceFor(space)).id)}/${enc(id.startsWith('goals/') ? id : `goals/${id}`)}`;
  };
  const asked = (a: Asked) => ({ ...(a.period ? { period: a.period } : {}), ...(a.scale ? { scale: a.scale } : {}) });
  return [
    {
      name: 'dodo_goals_get',
      description: 'The goals in focus in a period (without scale and period: the first of periods_with_goals, which lists where there are goals now; a period that has ended stays there until goals are chosen for the next one), with what happened for each: marks (progress, results) with date, text and source, and the counts before the period; carried ones (from the last period, not kept yet); the notes on the period; the goals of the larger scales; earlier goals of this scale. A life goal has no period: its marks are those of this season, by the goal they came from, with the goals in focus for it that gave none. Facts, not plans. Read dodo_guide topic "goals" first.',
      inputSchema: { type: 'object', properties: { space: SPACE, scale: SCALE, period: PERIOD }, required: ['space'] },
      async run(a: Asked) {
        const s = await spaceFor(a.space);
        const p = await api('GET /api/goals/:space', `/api/goals/${q(s.id)}?${Object.entries(asked(a)).map(([k, v]) => `${k}=${q(v)}`).join('&')}`);
        const [main, ...larger] = p.periods;
        return prune({
          today: p.today, scales: [...p.scales, 'life'], periods_with_goals: p.tabs.map(t => ({ period: t.period, label: t.label, scale: t.kind, goals: t.count })), when: p.when, ...periodOut(main!), previous_period: p.scale === 'life' ? undefined : p.previous, next_period: p.scale === 'life' ? undefined : p.next,
          larger: larger.filter(x => x.goals.length).map(x => ({ period: x.period, label: x.label, goals: x.goals.map(g => prune({ id: g.id, title: g.title, for: g.for.map(f => f.id), carried: g.carried ? true : undefined })) })),
          earlier: p.earlier.map(refOut),
        });
      },
    },
    {
      name: 'dodo_goal_get',
      description: 'One goal with everything: its vision, its results (reached or not yet), its whole history (newest first, by period), all counts, what it is for, the tasks, projects and calendar events linked to it, the goals that are for it.',
      inputSchema: { type: 'object', properties: { space: SPACE, goal: GOAL }, required: ['space', 'goal'] },
      async run(a: { space: string; goal: string }) { return detailOut(await api('GET /api/goals/:space/:id', await url(a.space, a.goal))); },
    },
    {
      name: 'dodo_goal_save',
      description: 'A new goal (title, without goal), put in focus in a period; or changes of one (goal and the fields to change; the title renames it: use the id in the answer). Only goals the person asked for, in their words. To move one to another scale or take it up again: dodo_goals_plan.',
      inputSchema: {
        type: 'object', properties: {
          space: SPACE, goal: S('string', 'The id of the goal to change; none: a new one.'), title: S('string', 'The goal, in the person\'s words.'),
          for: { type: ['array', 'null'], items: { type: 'string' }, description: 'The goals this one serves, by id: any larger ones, several if so. The whole list; null or [] clears.' },
          links: { type: ['array', 'null'], items: { type: 'string' }, description: 'Ids of tasks and projects, and paths of calendar events (dodo_list_events), whose completions count as its progress ("projects/music"). A goal in a Space of one person may link to the person\'s other Spaces: "<space>:projects/trips"; nobody there sees it. The whole list; null or [] clears.' },
          vision: STR_OR_NULL('What it looks like when it is so, in the person\'s words; one text, Markdown.'),
          scale: S('string', 'New goal: week, month, season, year or life: put in its current period.'), period: S('string', 'New goal: instead of scale, a period that has not ended, by its id.'), ...REQUEST,
        }, required: ['space'],
      },
      async run(a: Asked & RequestArg & { goal?: string; title?: string; for?: string[] | null; links?: string[] | null; vision?: string | null }) {
        if ('notes' in a) fail('a goal has a vision, not notes: give vision');
        const f = withRequest(a, { ...(a.title !== undefined ? { title: a.title } : {}), ...(a.for !== undefined ? { for: a.for ?? [] } : {}), ...(a.links !== undefined ? { links: a.links ?? [] } : {}), ...(a.vision !== undefined ? { vision: a.vision } : {}) });
        if (a.goal) {
          if (a.scale || a.period) fail('scale and period are for a new goal: to move a goal use dodo_goals_plan (focus, with rescale for another scale)');
          const g = await api('PATCH /api/goals/:space/:id', await url(a.space, a.goal), f);
          return { ...detailOut(g), ...(g.renamed ? { renamed: g.renamed } : {}) };
        }
        if (!a.scale && !a.period) fail('a new goal needs its scale (week, month, season, year, life) or a period');
        const s = await spaceFor(a.space);
        return detailOut(await api('POST /api/goals/:space', `/api/goals/${q(s.id)}`, { ...f, title: a.title || fail('title is required'), ...asked(a) }));
      },
    },
    {
      name: 'dodo_goal_delete',
      description: 'Delete a goal with its whole history, also from past periods. Only when the person asks for exactly that: to stop focusing on one, let it go with dodo_goals_plan (its history stays).',
      inputSchema: { type: 'object', properties: { space: SPACE, goal: GOAL, ...REQUEST }, required: ['space', 'goal'] },
      async run(a: { space: string; goal: string } & RequestArg) { return api('DELETE /api/goals/:space/:id', await url(a.space, a.goal), withRequest(a, {})); },
    },
    {
      name: 'dodo_goal_mark',
      description: 'Record something that happened for a goal: text and kind. progress: something was done for it; result: something the goal aims for was reached, only when the person says so, or with reached: false named in advance (no date); note: no mark, only in the history. Completed linked tasks, checked linked events and results of lower goals count by themselves: don\'t record them again. '
        + 'With record (its id from dodo_goal_get): change that record (an open result that came true: reached: true, with its date), or with remove delete it. With raise (the id of a record that came from a task or an event): make it a result; give text too: how it was met, in the person\'s words.',
      inputSchema: {
        type: 'object', properties: {
          space: SPACE, goal: GOAL, kind: S('string', `${MARK_KINDS.join(' | ')}; default progress`, { enum: [...MARK_KINDS] }), text: S('string', 'What happened, a phrase in the person\'s words.'),
          date: S('string', 'YYYY-MM-DD or YYYY-MM-DD HH:MM, past; default now.'), reached: S('boolean', 'A result: false = not yet, only named; true = it came true (date, default now). A new one is reached unless you say false.'), record: S('string', 'An existing written record to change; for an open result its text will do.'), remove: S('boolean', 'With record: delete it.'),
          raise: S('string', 'A record that came from a task or an event, to stand as a result.'), ...REQUEST,
        }, required: ['space', 'goal'],
      },
      async run(a: { space: string; goal: string; kind?: MarkKind; text?: string; date?: string; reached?: boolean; record?: string; remove?: boolean; raise?: string } & RequestArg) {
        const u = `${await url(a.space, a.goal)}/marks` as const;
        if (a.reached === false && a.date) fail('a result not reached yet has no date');
        const at = a.reached === false ? null : a.date ? dateOut(dateIn(a.date, 'date'))! : a.reached && a.record ? 'now' : undefined;
        const f = withRequest(a, { ...(a.kind ? { kind: a.kind } : a.reached !== undefined ? { kind: 'result' as const } : {}), ...(a.text ? { text: a.text } : {}), ...(at !== undefined ? { at } : {}) });
        if (a.remove && !a.record) fail('remove needs record: the id of the record to delete');
        if (a.record && a.raise) fail('give record or raise, not both');
        if (a.remove) return detailOut(await api('DELETE /api/goals/:space/:id/marks', u, withRequest(a, { record: a.record! })));
        if (a.record) return detailOut(await api('PATCH /api/goals/:space/:id/marks', u, { ...f, record: a.record }));
        return detailOut(await api('POST /api/goals/:space/:id/marks', u, { ...f, ...(a.raise ? { raise: a.raise } : { text: a.text || fail('text is required: what happened') }) }));
      },
    },
    {
      name: 'dodo_goals_plan',
      description: 'Choose the goals of a period, as one commit or none. Ops: focus {goal, index?, rescale?}: keep a carried goal, take up an earlier one, or change its place; rescale: true moves it here from another scale (its history stays). unfocus {goal}: out of this period. keep_all: keep every carried goal. '
        + 'set {planned: true}: the choosing is finished, and the carried goals not kept leave (null undoes it); set {notes}: the notes on the period (also a past one). The next period can be filled ahead.',
      inputSchema: {
        type: 'object', properties: {
          space: SPACE, scale: SCALE, period: PERIOD,
          ops: {
            type: 'array', description: 'The operations, in order.', items: {
              type: 'object', properties: {
                op: S('string', GOAL_OPS.join(' | '), { enum: [...GOAL_OPS] }), goal: S('string', 'focus, unfocus: the goal\'s id.'), index: S('number', 'focus: its place, from 0; default the end.'),
                rescale: S('boolean', 'focus: move it from another scale.'), planned: { type: ['boolean', 'string', 'null'], description: 'set: true (today) or a date; null: not finished.' }, notes: STR_OR_NULL('set: the notes on the period; null clears.'),
              }, required: ['op'],
            },
          },
          message: S('string', 'Commit message (default: a summary).'), dry_run: S('boolean', 'Check and show the result; change nothing.'), ...REQUEST,
        }, required: ['space', 'ops'],
      },
      async run(a: PlanArgs) {
        const s = await spaceFor(a.space);
        if (!Array.isArray(a.ops) || !a.ops.length) fail('ops must be a non-empty list');
        const ops = a.ops.map(({ notes, ...op }): PlanOp => ({ ...op, ...(notes !== undefined ? { review: notes } : {}) }));
        const p = await api('POST /api/goals/:space/focus', `/api/goals/${q(s.id)}/focus`, withRequest(a, { ...asked(a), ops, ...(a.message ? { message: a.message } : {}), ...(a.dry_run ? { dry_run: true } : {}) }));
        return { ...(p.dry_run ? { dry_run: true } : {}), ...periodOut(p) };
      },
    },
  ];
}
