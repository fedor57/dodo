// Plans (week day lines, goals) and messages for the board.
import { enc, q } from '../context.ts';
import { REQUEST, S } from '../schema.ts';
import { fail, prune } from '../shapes.ts';
import { formatPlanLine, isBad } from '../../shared/lines.ts';
import { weekOf, periodKind, periodRange } from '../../shared/rhythm.ts';
import { PLAN_OPS, type BoardMessage, type Plan, type PlanEntry, type PlanOp } from '../../shared/types.ts';
import type { McpContext } from '../context.ts';
import type { Tool } from '../schema.ts';

const PERIOD = S('string', 'Default this week. A week is named by its Sunday: "2027-01-W1" is the week of January\'s first Sunday (28 Dec 2026 - 3 Jan 2027); a month "2027-01", a season "2027-winter", a year "2027". Answers give the dates.');
const LISTS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun', 'todo', 'doing', 'done'];
const lineOut = (e: PlanEntry): string => (isBad(e) ? `?? ${e.raw}  (could not read: ${e.bad})` : formatPlanLine(e));

// A plan as the agent sees it: the lines as the file writes them.
function planOut(p: Plan) {
  const days = Object.fromEntries(Object.entries(p.days).filter(([, l]) => l?.length).map(([d, l]) => [d, l!.map(lineOut)]));
  return prune({
    space: p.space, period: p.period, dates: p.period === 'life' ? undefined : Object.values(periodRange(p.period) ?? {}).join(' to '), exists: p.exists || undefined, status: p.status, note: p.note,
    days: Object.keys(days).length ? days : undefined,
    todo: p.todo.map(lineOut), doing: p.doing.map(lineOut), done: p.done.map(lineOut), review: p.review,
    comments: p.comments.map(c => `${c.author}, ${c.postedAt}: ${c.text}`),
  });
}

const period = (v: unknown): string => {
  const p = v ? String(v).trim() : weekOf(new Date().toLocaleDateString('sv'));
  return periodKind(p) ? p : fail(`${p} is not a period: a week is "2027-01-W1" (the month of its Sunday, and which Sunday of it), a month "2027-01", a season "2027-winter", a year "2027"`);
};

export function planTools({ api, spaceFor, withRequest }: McpContext): Tool[] {
  return [
    {
      name: 'dodo_plan_get',
      description: 'A plan file: a week\'s day lines (mon..sun) and goals, or a month\'s or year\'s goals (todo, doing, done). Lines use the plan line syntax: "<what> [@slot|@HH:MM] [+person] [effort] [!] [done HH:MM | skipped reason] [-- note]", where <what> is an item path without "projects/" or free text. Read dodo_guide topic "tasks" first.',
      inputSchema: { type: 'object', properties: { space: S('string', 'Space id.'), period: PERIOD }, required: ['space'] },
      async run(a: { space: string; period?: string }) {
        const s = await spaceFor(a.space);
        return planOut(await api('GET /api/plan/:space/:period', `/api/plan/${q(s.id)}/${enc(period(a.period))}`));
      },
    },
    {
      name: 'dodo_plan_apply',
      description: `Change a plan file, all operations as one commit or none. Ops (${PLAN_OPS.join(', ')}): add {list, line, index?}; replace {list, index|what, line}; remove {list, index|what}; move {list, index|what, to}; done {list, index|what, at?} (a line for a one-off task completes the task; a goal moves to done; with what and no such line, it is added as done); skip {list, index|what, reason?} (cancels an occurrence: "no lesson: half term"); undo {list, index|what}; set {status?, note?, review?}. list: mon..sun or todo/doing/done.`,
      inputSchema: {
        type: 'object', properties: {
          space: S('string', 'Space id.'), period: PERIOD,
          ops: {
            type: 'array', description: 'The operations, in order.', items: {
              type: 'object', properties: {
                op: S('string', PLAN_OPS.join(' | '), { enum: [...PLAN_OPS] }), list: S('string', LISTS.join(' | '), { enum: LISTS }),
                index: S('number', 'Position in the list, from 0.'), what: S('string', 'The line\'s item path or text: finds the first such line.'),
                line: S('string', 'A whole line in the plan line syntax.'), to: S('string', 'Target list for move.', { enum: LISTS }),
                at: S('string', 'HH:MM, for done (default now).'), reason: S('string', 'For skip.'),
                status: S('string', 'For set.'), note: S('string', 'For set.'), review: S('string', 'For set.'),
              }, required: ['op'],
            },
          },
          message: S('string', 'Commit message (default: a summary).'),
          dry_run: S('boolean', 'Check and show the result; change nothing.'),
          ...REQUEST,
        }, required: ['space', 'ops'],
      },
      async run(a: { space: string; period?: string; ops: PlanOp[]; message?: string; dry_run?: boolean; request?: number }) {
        const s = await spaceFor(a.space);
        if (!Array.isArray(a.ops) || !a.ops.length) fail('ops must be a non-empty list');
        const p = await api('POST /api/plan/:space/:period', `/api/plan/${q(s.id)}/${enc(period(a.period))}`, withRequest(a, { ops: a.ops, message: a.message, dry_run: a.dry_run }));
        return { ...(p.dry_run ? { dry_run: true } : {}), ...planOut(p) };
      },
    },
    {
      name: 'dodo_messages',
      description: 'Messages: short notes on the family board ("Cutlets in the fridge", "Ella, your music school pass"), not tasks; one file each in messages/. '
        + 'list: all of them; add: title (up to ~60 characters), who (members; none = everyone), at and until (see below); update: id and the fields to change (null clears); '
        + 'remove: id (a repeating one stops for good); dismiss: id, date (default today): no longer relevant: a one-off is removed, a repeating one is hidden that day only. '
        + 'at: when it shows: a date with an optional time window ("2026-12-11 07:00-09:00"), or a recurrence like a task\'s at ("every sat 07:00-10:00": a repeating message). '
        + 'Without at and until it shows from now to the end of the day after tomorrow. until: a one-off ends then (YYYY-MM-DD[ HH:MM]); a repeating one stops after that date. '
        + 'Days of a repeating one are planned like an `at` routine: skip a day with dodo_plan_apply (op skip, what: its id, e.g. "messages/ella-pass"); a line on another day adds that day.',
      inputSchema: {
        type: 'object', properties: {
          space: S('string', 'Space id (the one with the board).'),
          action: S('string', 'list | add | update | remove | dismiss', { enum: ['list', 'add', 'update', 'remove', 'dismiss'] }),
          id: S('string', 'update, remove, dismiss: the message id (messages/<name>).'),
          title: S('string', 'add, update: the text.'),
          who: { type: ['string', 'array', 'null'], items: { type: 'string' }, description: 'add, update: member name(s) or email(s) it is for; none = everyone.' },
          at: S('string', 'add, update: "YYYY-MM-DD[ HH:MM[-HH:MM]]" or "every sat 07:00-10:00".'),
          until: S('string', 'add, update: YYYY-MM-DD or YYYY-MM-DD HH:MM.'),
          alert: { type: ['string', 'null'], description: 'add, update: "HH:MM 30m" (or 1h): from then, for that long, on a day it shows and until done, the board covers its page with the message and beeps every 2 minutes. For what must not be missed at a moment ("your pass" before leaving); null clears.' },
          notes: S('string', 'add, update: context, e.g. which context/ file says on which days it applies.'),
          date: S('string', 'dismiss: YYYY-MM-DD, default today.'),
          ...REQUEST,
        }, required: ['space', 'action'],
      },
      async run(a: { space: string; action: string; id?: string; title?: string; who?: string | string[] | null; at?: string | null; until?: string | null; alert?: string | null; notes?: string | null; date?: string; request?: number }) {
        const s = await spaceFor(a.space);
        const url = `/api/messages/${q(s.id)}` as const;
        const out = (m: BoardMessage) => prune({ id: m.id, title: m.title, for: m.who ?? undefined, at: m.at, until: m.until, alert: m.alert ?? undefined, repeating: m.repeating || undefined, by: m.by, notes: m.notes });
        const fields = Object.fromEntries((['title', 'who', 'at', 'until', 'alert', 'notes'] as const).filter(k => a[k] !== undefined).map(k => [k, a[k]]));
        const id = () => a.id || fail('id is required (see list)');
        switch (a.action) {
          case 'list': return (await api('GET /api/messages/:space', url)).map(out);
          case 'add': return out(await api('POST /api/messages/:space', url, withRequest(a, { ...fields, title: a.title || fail('title is required') })));
          case 'update': return out(await api('PATCH /api/messages/:space', url, withRequest(a, { ...fields, id: id() })));
          case 'remove': return api('DELETE /api/messages/:space', url, withRequest(a, { id: id() }));
          case 'dismiss': return api('POST /api/messages/:space/dismiss', `${url}/dismiss`, withRequest(a, { id: id(), ...(a.date ? { date: a.date } : {}) }));
        }
        return fail('action must be list, add, update, remove or dismiss');
      },
    },
  ];
}
