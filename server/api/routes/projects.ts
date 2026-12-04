// Projects: list, create, edit (rename moves the folder), delete (to archive/); reorder projects
// or sections.
import * as engine from '../../engine.ts';
import { fail } from '../../errors.ts';
import { findProject, projectAt } from '../../engine.ts';
import { access, inScope } from '../../identity.ts';
import { actor, parseSecId, projectFields, short } from '../input.ts';
import { apiProject } from '../shape.ts';
import type { App } from '../../types.ts';
import type { Router } from '../router.ts';

export function projectRoutes({ route }: Router, _app: App): void {
  route('GET', '/api/projects', ({ user, query }) => inScope(user, query.space)
    .flatMap(({ s }) => s.data.projects.map(p => apiProject(s, p))));

  route('POST', '/api/projects', async ({ user, body }) => {
    const s = access(user, body.space, true);
    const path = await s.change(`Add project: ${short(body.name)}`, actor(user, body), (tx, data) => {
      const f = projectFields(body, data);
      if (!f.title) return fail(400, 'name is required');
      return engine.createProject(tx, data, { ...f, title: f.title });
    });
    return apiProject(s, projectAt(s.data, path)!);
  });

  route('PATCH', '/api/projects/:space/:id', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const old = findProject(s.data, params.id);
    const msg = 'name' in body && body.name !== old.title ? `Rename project: ${short(old.title)} → ${short(body.name)}` : `Edit project: ${short(old.title)}`;
    const path = await s.change(msg, actor(user, body), (tx, data) => engine.updateProject(tx, data, params.id, projectFields(body, data)));
    return { ...apiProject(s, projectAt(s.data, path)!), ...(path !== params.id ? { renamed: { from: `${s.id}/${params.id}`, to: `${s.id}/${path}` } } : {}) };
  });

  route('DELETE', '/api/projects/:space/:id', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const archived = await s.change(`Delete project: ${short(findProject(s.data, params.id).title)}`, actor(user, body), (tx, data) => engine.deleteProject(tx, data, params.id));
    return { deleted: [params.id], archived };
  });

  // Reorder: ids in their new order (projects or sections of one space). Tasks have no stored
  // order: they sort by priority, closeness of the deadline / due date, and name.
  route('POST', '/api/reorder', async ({ user, body }) => {
    const s = access(user, body.space, true);
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : fail(400, 'ids must be a list');
    if (body.kind === 'projects') {
      await s.change('Reorder projects', actor(user, body), (tx, data) => engine.reorderProjects(tx, data, ids));
    } else if (body.kind === 'sections') {
      const xs = ids.map(parseSecId);
      await s.change('Reorder sections', actor(user, body), (tx, data) => engine.reorderSections(tx, data, xs[0]?.project, xs.map(x => x.name)));
    } else fail(400, 'bad kind');
    return { ok: true };
  });
}
