// Plans (week day lines, goals) and announcements.
import { enc, q } from '../context.ts';
import { REQUEST, S } from '../schema.ts';
import { fail, prune } from '../shapes.ts';
import { formatPlanLine, isBad } from '../../shared/lines.ts';
import { weekOf, periodKind } from '../../shared/rhythm.ts';
import { PLAN_OPS, type AnnouncementOut, type Plan, type PlanEntry, type PlanOp } from '../../shared/types.ts';
import type { McpContext } from '../context.ts';
import type { Tool } from '../schema.ts';

const LISTS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun', 'todo', 'doing', 'done'];
const lineOut = (e: PlanEntry): string => (isBad(e) ? `?? ${e.raw}  (could not read: ${e.bad})` : formatPlanLine(e));

// A plan as the agent sees it: the lines as the file writes them.
function planOut(p: Plan) {
  const days = Object.fromEntries(Object.entries(p.days).filter(([, l]) => l?.length).map(([d, l]) => [d, l!.map(lineOut)]));
  return prune({
    space: p.space, period: p.period, exists: p.exists || undefined, status: p.status, note: p.note,
    days: Object.keys(days).length ? days : undefined,
    todo: p.todo.map(lineOut), doing: p.doing.map(lineOut), done: p.done.map(lineOut), review: p.review,
    comments: p.comments.map(c => `${c.author}, ${c.postedAt}: ${c.text}`),
  });
}

const period = (v: unknown): string => {
  const p = v ? String(v).trim() : weekOf(new Date().toLocaleDateString('sv'));
  return periodKind(p) ? p : fail('period must be YYYY-Www (a week), YYYY-MM (a month) or YYYY (a year)');
};

export function planTools({ api, spaceFor, withRequest }: McpContext): Tool[] {
  return [
    {
      name: 'dodo_plan_get',
      description: 'A plan file: a week\'s day lines (mon..sun) and goals, or a month\'s or year\'s goals (todo, doing, done). Lines use the plan line syntax: "<what> [@slot|@HH:MM] [+person] [effort] [!] [done HH:MM | skipped reason] [-- note]", where <what> is an item path without "projects/" or free text. Read dodo_guide topic "tasks" first.',
      inputSchema: { type: 'object', properties: { space: S('string', 'Space id.'), period: S('string', '"2026-W49", "2026-12" or "2026"; default this week.') }, required: ['space'] },
      annotations: { readOnlyHint: true },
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
          space: S('string', 'Space id.'), period: S('string', '"2026-W49", "2026-12" or "2026"; default this week.'),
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
      name: 'dodo_announce',
      description: 'Announcements: short messages on the family board ("Cutlets in the fridge", "Ella, take your music school pass"), not tasks. list: the current ones with their index; add: text (up to ~60 characters), who (members it is for; none = everyone), until (default 3 days: to the end of the day after tomorrow; 1 day = the end of today); remove: index and its text.',
      inputSchema: {
        type: 'object', properties: {
          space: S('string', 'Space id (the one with the board).'), action: S('string', 'list | add | remove', { enum: ['list', 'add', 'remove'] }),
          text: S('string', 'add: the message; remove: the text of the one to remove.'),
          who: { type: ['string', 'array'], items: { type: 'string' }, description: 'add: member name(s) it is for.' },
          until: S('string', 'add: YYYY-MM-DD or YYYY-MM-DD HH:MM.'), index: S('number', 'remove: its index from list.'),
          ...REQUEST,
        }, required: ['space', 'action'],
      },
      async run(a: { space: string; action: string; text?: string; who?: string | string[]; until?: string; index?: number; request?: number }) {
        const s = await spaceFor(a.space);
        const url = `/api/announcements/${q(s.id)}` as const;
        const out = (list: AnnouncementOut[]) => list.map(x => prune({ index: x.index, text: x.text, for: x.who.length ? x.who : undefined, until: x.until, by: x.author, at: x.at }));
        if (a.action === 'list') return out(await api('GET /api/announcements/:space', url));
        if (a.action === 'add') return out(await api('POST /api/announcements/:space', url, withRequest(a, { text: a.text || fail('text is required'), ...(a.who ? { who: a.who } : {}), ...(a.until ? { until: a.until } : {}) })));
        if (a.action === 'remove') {
          if (typeof a.index !== 'number') fail('index is required (see list)');
          return out(await api('DELETE /api/announcements/:space/:index', `${url}/${a.index}`, withRequest(a, a.text ? { text: a.text } : {})));
        }
        return fail('action must be list, add or remove');
      },
    },
  ];
}
