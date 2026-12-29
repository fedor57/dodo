// Where to start: the Spaces with their projects, the guides, and sync now.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { q } from '../context.ts';
import { S } from '../schema.ts';
import { fail, prune } from '../shapes.ts';
import type { McpContext } from '../context.ts';
import type { Tool } from '../schema.ts';

const GUIDE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'guide');
const GUIDES: Record<string, string> = { secretary: 'secretary.md', tasks: 'tasks.md', goals: 'goals.md' };
const guideText = (topic: string) => fs.readFileSync(path.join(GUIDE_DIR, GUIDES[topic]), 'utf8');

export function overviewTools({ api, spaces, spaceFor }: McpContext): Tool[] {
  return [
    {
      name: 'dodo_overview',
      description: 'Start here. Spaces visible to you (id, role, members, timezone, day planning and its slots, the scales of goals in use, the Space\'s own conventions for agents), their projects (id, name, sections) and today\'s date. Data problems (files dodo could not read) are listed too.',
      inputSchema: { type: 'object', properties: { space: S('string', 'Only this Space.') } },
      async run(a: { space?: string }) {
        const list = a.space ? [await spaceFor(a.space)] : await spaces(); // by id or name, like the other tools
        const out = [];
        for (const s of list) {
          const [projects, sections] = await Promise.all([
            api('GET /api/projects', `/api/projects?space=${q(s.id)}`), api('GET /api/sections', `/api/sections?space=${q(s.id)}`),
          ]);
          out.push(prune({
            id: s.id, name: s.name, role: s.role, timezone: s.timezone, repo: s.repo || undefined,
            plan: s.plan, ...(s.plan === 'off' ? {} : { slots: prune({ weekdays: s.slots, weekends: Object.keys(s.slotsWeekend).length ? s.slotsWeekend : undefined }) }),
            goals: s.goals,
            members: s.members.map(m => `${m.name || ''} <${m.email}> ${m.role}`.trim()),
            conventions: s.conventions || undefined,
            projects: projects.map(p => ({ id: p.id, name: p.name, sections: sections.filter(x => x.projectId === p.id).map(x => x.name) }))
              .map(p => (p.sections.length ? p : { id: p.id, name: p.name })),
            problems: s.problems?.length ? s.problems.map(x => `${x.file}: ${x.message}`) : undefined,
          }));
        }
        return { today: new Date().toLocaleDateString('sv'), spaces: out };
      },
    },
    {
      name: 'dodo_guide',
      description: 'How to do things well in dodo. Topics: "secretary" (processing requests: the steps, when to ask, trust, the closing summary; read it before processing requests), "tasks" (choosing fields, projects, notes and links), "goals" (progress and results, what not to invent, how a review goes; read it before using the goal tools). With space, the Space\'s own conventions are added.',
      inputSchema: { type: 'object', properties: { topic: S('string', 'secretary, tasks or goals', { enum: Object.keys(GUIDES) }), space: S('string', 'Add this Space\'s conventions.') }, required: ['topic'] },
      async run(a: { topic: string; space?: string }) {
        if (!GUIDES[a.topic]) fail(`topics: ${Object.keys(GUIDES).join(', ')}`);
        const list = (await spaces()).filter(s => (a.space ? s.id === a.space : true) && s.conventions);
        const own = list.map(s => `# Conventions of Space "${s.id}" (from its AGENTS.md; they override the defaults above)\n\n${s.conventions}`).join('\n\n');
        return guideText(a.topic) + (own ? '\n\n' + own : '');
      },
    },
  ];
}

export function syncTool({ api }: McpContext): Tool {
  return {
    name: 'dodo_sync',
    description: 'Pull and push the Space repos and refresh the synced calendars now (dodo syncs the repos by itself every 45 s).',
    inputSchema: { type: 'object', properties: { space: S('string', 'Only this Space.') } },
    async run(a: { space?: string }) { await api('POST /api/sync', a.space ? `/api/sync?space=${q(a.space)}` : '/api/sync'); return { ok: true }; },
  };
}
