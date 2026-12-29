// What was completed in a Space, from the live tasks and the archive (server/archive.ts): asked for a
// range of at most a year, never part of the state the app loads.
import { completed, completedYears } from '../../archive.ts';
import { fail } from '../../errors.ts';
import { access } from '../../identity.ts';
import { DATE_RE } from '../input.ts';
import { apiTask } from '../shape.ts';
import { todayIn } from '../../engine.ts';
import { addDays, fromYmd, ymd } from '../../../shared/dates.ts';
import type { Router } from '../router.ts';

const MAX_DAYS = 366;

export function completedRoutes({ route }: Router): void {
  route('GET', '/api/completed/:space', async ({ user, params, query }) => {
    const s = access(user, params.space);
    const date = (k: 'from' | 'to', or: string): string => (!query[k] ? or : DATE_RE.test(query[k]) && ymd(fromYmd(query[k])) === query[k] ? query[k] : fail(400, `${k} must be a date, YYYY-MM-DD`));
    const to = date('to', ymd(todayIn(s.data.space.timezone)));
    const from = date('from', ymd(addDays(fromYmd(to), 1 - 365)));
    const days = Math.round((fromYmd(to).getTime() - fromYmd(from).getTime()) / 864e5) + 1;
    if (days < 1) fail(400, 'from is after to');
    if (days > MAX_DAYS) fail(400, `at most ${MAX_DAYS} days at once: ask for one year at a time`);
    const project = query.project || null;
    const found = await completed(s, from, to, project ?? undefined);
    return {
      from, to,
      tasks: found.filter(d => !d.withParent && (!project || query.sub === '1' || d.task.project === project))
        .map(d => ({ ...apiTask(s, d.task), ...(d.archived ? { archived: true as const } : {}), day: d.stamp.slice(0, 10) })),
      years: project ? await completedYears(s, project) : [],
    };
  });
}
