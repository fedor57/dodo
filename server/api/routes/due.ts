// Across Spaces: what is due (the overview), and quick add (a line of text -> a task).
import { fail } from '../../errors.ts';
import { access } from '../../identity.ts';
import { apiTask, memberEmail } from '../shape.ts';
import { createTask } from './tasks.ts';
import { fromYmd, ymd, addDays } from '../../../shared/dates.ts';
import { secId } from '../../../shared/ids.ts';
import { parseQuickAdd } from '../../../shared/quickadd.ts';
import type { App, User } from '../../types.ts';
import type { Router } from '../router.ts';

// Projects available to quick-add parsing for a user: [{key, name, space, id, sections}]
function quickAddProjects(user: User) {
  return user.visible.filter(v => v.role !== 'viewer').flatMap(({ s }) => s.data.projects.map(p => ({
    key: `${s.id}/${p.path}`, name: p.title, space: s.id, id: p.path,
    sections: p.sections.map(name => ({ key: secId(p.path, name), name, id: secId(p.path, name) })),
  })));
}

export function dueRoutes({ route }: Router, _app: App): void {
  // Overview across spaces: open tasks with a date or deadline up to `to` (and everything overdue).
  route('GET', '/api/due', ({ user, query }) => {
    const from = query.from || ymd(new Date());
    const to = query.to || ymd(addDays(fromYmd(from), 7));
    return user.visible.flatMap(({ s }) => s.data.tasks
      .filter(t => !t.done && (!query.assignee || (t.assignee || []).some(w => memberEmail(s, w)?.toLowerCase() === query.assignee.toLowerCase())))
      .filter(t => (t.due && t.due.slice(0, 10) <= to) || (t.deadline && t.deadline <= to))
      .map(t => apiTask(s, t)))
      .sort((a, b) => (a.due?.date || a.deadline || '').localeCompare(b.due?.date || b.deadline || ''));
  });

  route('POST', '/api/quick-add', ({ user, body }) => {
    const projects = quickAddProjects(user);
    const r = parseQuickAdd(String(body.text || ''), { projects });
    const space = r.project?.space || body.space || projects[0]?.space || fail(400, 'no writable space');
    const s = access(user, space, true);
    return createTask(user, s, {
      title: r.title, priority: r.priority || 4, due: r.due, deadline: r.deadline,
      projectId: r.project?.id || (body.space === space && body.projectId) || 'inbox',
      sectionId: r.section?.id || null, request: body.request,
    });
  });
}
