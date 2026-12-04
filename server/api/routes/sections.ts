// Sections of a project: list, add, rename / collapse, delete. Ids are "<project>#<name>".
import * as engine from '../../engine.ts';
import { findProject, projectAt } from '../../engine.ts';
import { access, inScope } from '../../identity.ts';
import { actor, oneLine, parseSecId, short } from '../input.ts';
import { apiSections } from '../shape.ts';
import type { App } from '../../types.ts';
import type { Router } from '../router.ts';

export function sectionRoutes({ route }: Router, _app: App): void {
  route('GET', '/api/sections', ({ user, query }) => inScope(user, query.space)
    .flatMap(({ s }) => s.data.projects.filter(p => !query.projectId || p.path === query.projectId).flatMap(p => apiSections(s, p))));

  route('POST', '/api/sections', async ({ user, body }) => {
    const s = access(user, body.space, true);
    const name = oneLine(body.name || '', 'name', 200, 'name is required');
    const p = findProject(s.data, String(body.projectId));
    await s.change(`Add section: ${short(name)}`, actor(user, body), (tx, data) => engine.addSection(tx, data, p.path, name));
    return apiSections(s, projectAt(s.data, p.path)!).find(x => x.name === name);
  });

  route('PATCH', '/api/sections/:space/:id', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const x = parseSecId(params.id);
    const name = 'name' in body ? oneLine(body.name, 'name', 200) : undefined;
    await s.change(name && name !== x.name ? `Rename section: ${short(x.name)} → ${short(name)}` : `Edit section: ${short(x.name)}`, actor(user, body),
      (tx, data) => engine.updateSection(tx, data, x.project, x.name, { name, collapsed: 'collapsed' in body ? !!body.collapsed : undefined }));
    return apiSections(s, findProject(s.data, x.project)).find(y => y.name === (name || x.name));
  });

  route('DELETE', '/api/sections/:space/:id', async ({ user, params, body }) => {
    const s = access(user, params.space, true);
    const x = parseSecId(params.id);
    await s.change(`Delete section: ${short(x.name)}`, actor(user, body), (tx, data) => engine.deleteSection(tx, data, x.project, x.name));
    return { deleted: [params.id] };
  });
}
