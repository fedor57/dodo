// Projects: create (with sections), change.
import { enc, q } from '../context.ts';
import { REQUEST, S, STR_OR_NULL } from '../schema.ts';
import type { McpContext } from '../context.ts';
import type { RequestArg, Tool } from '../schema.ts';

export function projectTools({ api, withRequest, spaceFor, resolveProject }: McpContext): Tool[] {
  return [
    {
      name: 'dodo_create_project',
      description: 'Create a project (optionally inside another project) or add sections to an existing one. A project is a lasting place for tasks, with no end: not for an outcome (a goal) or for work with several steps (a task with sub-tasks).',
      inputSchema: {
        type: 'object', properties: {
          space: S('string', 'Space id.'), name: S('string', 'Project name; if it exists, only the sections are added.'),
          parent: S('string', 'Parent project id or name.'), color: S('string', 'Color name, e.g. red, blue, green, charcoal.'),
          sections: { type: 'array', items: { type: 'string' }, description: 'Section names to add.' }, ...REQUEST,
        }, required: ['space', 'name'],
      },
      async run(a: { space: string; name: string; parent?: string; color?: string; sections?: string[] } & RequestArg) {
        const space = (await spaceFor(a.space)).id;
        const projects = await api('GET /api/projects', `/api/projects?space=${q(space)}`);
        const parent = a.parent ? (await resolveProject(space, a.parent)).id : null;
        let p = projects.find(x => x.name.toLowerCase() === a.name.toLowerCase() && (x.parentId || null) === parent);
        if (!p) p = await api('POST /api/projects', '/api/projects', withRequest(a, { space, name: a.name, parentId: parent, ...(a.color ? { color: a.color } : {}) }));
        const have = (await api('GET /api/sections', `/api/sections?space=${q(space)}&projectId=${q(p.id)}`)).map(x => x.name);
        for (const name of a.sections || []) if (!have.includes(name)) await api('POST /api/sections', '/api/sections', withRequest(a, { space, projectId: p.id, name }));
        return { space, id: p.id, name: p.name, sections: [...have, ...(a.sections || []).filter(x => !have.includes(x))] };
      },
    },
    {
      name: 'dodo_update_project',
      description: 'Rename a project, change its color or description, or move it under another project.',
      inputSchema: {
        type: 'object', properties: {
          space: S('string', 'Space id.'), project: S('string', 'Project id or name.'),
          name: S('string', 'New name (renames the folder).'), color: S('string', 'Color name.'),
          description: STR_OR_NULL('Markdown, kept in the project\'s README.md; null clears.'), parent: STR_OR_NULL('New parent project id or name; null for top level.'), ...REQUEST,
        }, required: ['space', 'project'],
      },
      async run(a: { space: string; project: string; name?: string; color?: string; description?: string | null; parent?: string | null } & RequestArg) {
        const space = (await spaceFor(a.space)).id;
        const p = await resolveProject(space, a.project);
        const body: { name?: string; color?: string; description?: string; parentId?: string | null } = {};
        for (const k of ['name', 'color'] as const) if (a[k] !== undefined) body[k] = a[k];
        if (a.description !== undefined) body.description = a.description ?? '';
        if (a.parent !== undefined) body.parentId = a.parent ? (await resolveProject(space, a.parent)).id : null;
        const r = await api('PATCH /api/projects/:space/:id', `/api/projects/${q(space)}/${enc(p.id)}`, withRequest(a, body));
        return { space, id: r.id, name: r.name, parent: r.parentId || undefined, renamed: r.renamed };
      },
    },
  ];
}
