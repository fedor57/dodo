// dodo web server: static UI + JSON API over the Space repos.
// Usage: node server/server.js [config.json]   (default: $DODO_CONFIG or data/config.json)
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSpaces } from './store.js';
import { tokenFor, githubConfigured, createIssue, listIssues, getIssue, recentComments, commentOnIssue, setIssueState, botIdentity, STATES } from './github.js';
import { attribute, nextFor, footerFor, personFooter, stripMarkers, spaceConventions } from './requests.js';
import { verifyAccessJwt } from './auth.js';
import { OAuth, oauthError, consentPage } from './oauth.js';
import { createMcp } from '../mcp/tools.js';
import { stampToIso, localStamp } from './format.js';
import * as engine from './engine.js';
import { fail, findTask, findProject, taskAt, projectAt } from './engine.js';
import { fromYmd, ymd, addDays } from '../public/lib/dates.js';
import { parseQuickAdd } from '../public/lib/quickadd.js';
import { COLORS } from '../public/lib/model.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC = path.join(ROOT, 'public');
const configPath = path.resolve(process.argv[2] || process.env.DODO_CONFIG || path.join(ROOT, 'data/config.json'));
const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
// Space paths are relative to the config file.
for (const s of config.spaces || []) s.path = path.resolve(path.dirname(configPath), s.path);
// GitHub App settings may come from the config instead of the environment.
if (config.github?.appId && !process.env.GITHUB_APP_ID) {
  process.env.GITHUB_APP_ID = String(config.github.appId);
  process.env.GITHUB_APP_PRIVATE_KEY_PATH = config.github.privateKeyPath.replace(/^~(?=\/)/, process.env.HOME);
}

// Dev mode signs everyone in as devEmail: only ever on this machine.
if (config.auth?.mode === 'dev' && !['127.0.0.1', 'localhost', '::1'].includes(process.env.HOST || config.host || '127.0.0.1')) {
  console.error('auth.mode "dev" is only allowed with host 127.0.0.1 / localhost.');
  process.exit(1);
}

const spaces = await openSpaces(config, { gitAuthor: config.gitAuthor, tokenFor: githubConfigured() ? tokenFor : null });
const spaceById = id => spaces.find(s => s.id === id);

// ---------- auth ----------
// API tokens for local tools (the MCP server, scripts): config.apiTokens = [{name, email, sha256}].
// Only hashes are stored; scripts/create-token.js makes one.
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const oauth = new OAuth(path.join(path.dirname(configPath), 'oauth.json'));
const apiTokens = new Map((config.apiTokens || []).map(t => [t.sha256, { email: t.email, client: t.client || t.name }]));

// Cloudflare mode: the Access JWT must verify (team domain + application AUD from config);
// requests without a valid token are rejected even if they carry an email header.
// Returns {email, client}: client names the agent behind a token (null for a person in the browser).
async function authenticate(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    return apiTokens.get(sha256(token)) || oauth.verify(token) || null;
  }
  return browserUser(req);
}

// A person in the browser (Cloudflare Access, or dev mode). Never a token.
async function browserUser(req) {
  const mode = config.auth?.mode || 'cloudflare';
  if (mode === 'cloudflare') {
    const token = req.headers['cf-access-jwt-assertion'] || /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(req.headers.cookie || '')?.[1];
    try { const email = await verifyAccessJwt(token, config.auth); return email ? { email, client: null } : null; } catch (e) { console.error('Access verification failed:', e.message); return null; }
  }
  if (mode === 'dev') return config.auth.devEmail ? { email: config.auth.devEmail, client: null } : null;
  return null;
}

function userFor(who) {
  if (!who?.email) return null;
  const { email, client } = who;
  const visible = spaces.map(s => ({ s, role: s.roleOf(email) })).filter(x => x.role);
  if (!visible.length) return null;
  const member = visible[0].s.data.space.members.find(m => m.email.toLowerCase() === email.toLowerCase());
  return { email, name: member?.name || email, client: client || null, visible };
}

// ---------- helpers ----------
function access(user, spaceId, write = false) {
  const v = user.visible.find(x => x.s.id === spaceId) || fail(404, `No such space: ${spaceId}`);
  if (write && v.role === 'viewer') fail(403, 'Read-only access to this space');
  return v.s;
}

// Who a commit is for, the agent that made it, and the request (issue number) it belongs to.
const requestNo = body => {
  const n = body?.request;
  if (n == null || n === '') return null;
  return /^#?\d+$/.test(String(n)) ? Number(String(n).replace('#', '')) : fail(400, 'request must be an issue number');
};
const actor = (user, body) => ({ email: user.email, name: user.name, client: user.client, request: requestNo(body) });
const issueUrl = (s, n) => `https://github.com/${s.repo}/issues/${n}`;
const short = s => (s || '').replace(/\s+/g, ' ').slice(0, 60);

// ---------- API shape ----------
// Ids are repo paths. A section id is "<project path>#<section name>".
const secId = (project, name) => `${project}#${name}`;
function parseSecId(id) {
  const i = String(id).indexOf('#');
  return i < 0 ? fail(400, 'bad sectionId') : { project: id.slice(0, i), name: id.slice(i + 1) };
}

// The file keeps assignees as members' names (or emails); the API uses a list of emails.
const memberEmail = (s, who) => {
  if (!who) return null;
  const m = s.data.space.members.find(m => m.email?.toLowerCase() === who.toLowerCase() || m.name?.toLowerCase() === who.toLowerCase());
  return m ? m.email : who;
};
const memberLabel = (s, email) => {
  const m = email && s.data.space.members.find(m => m.email?.toLowerCase() === String(email).toLowerCase());
  return m ? (s.data.space.members.filter(x => x.name === m.name).length > 1 ? m.email : m.name) : email || null;
};
// `source` is a URL or a word ("Todoist", "dodo:personal/inbox/x").
const apiSource = src => (!src ? null : /^https?:\/\//.test(src) ? { type: 'link', url: src } : { type: src });
const apiTask = (s, t) => ({
  space: s.id, id: t.path, title: t.title, description: t.description,
  projectId: t.project, sectionId: t.section ? secId(t.project, t.section) : null, parentId: t.parent,
  priority: t.priority,
  due: t.due ? { date: t.due, string: t.repeat || '', recurring: !!t.repeat } : null,
  deadline: t.deadline || null, assignee: (t.assignee || []).map(w => memberEmail(s, w)), source: apiSource(t.source),
  comments: t.comments.map(c => ({ author: c.author, postedAt: c.at, text: c.text })),
  done: t.done ? stampToIso(engine.doneStamp(s.data, t), s.data.space.timezone) : null, created: t.created || null, updated: t.updated || null,
});
// Rank of a project among its siblings: position in the parent's `order` list (null = unlisted).
const rankOf = (s, p) => {
  const list = p.parent ? projectAt(s.data, p.parent)?.order || [] : s.data.space.order;
  const i = list.indexOf(p.path.slice(p.path.lastIndexOf('/') + 1));
  return i < 0 ? null : i + 1;
};
const apiProject = (s, p) => ({
  space: s.id, id: p.path, name: p.title, color: p.color, parentId: p.parent, order: p.inbox ? 0 : rankOf(s, p),
  favorite: p.favorite, collapsed: p.collapsed, ...(p.inbox ? { inbox: true } : {}), description: p.description,
});
const apiSections = (s, p) => p.sections.map((name, i) => ({
  space: s.id, id: secId(p.path, name), name, projectId: p.path, order: i + 1, collapsed: p.collapsed_sections.includes(name),
}));
const taskOut = (s, path, from) => {
  const t = taskAt(s.data, path);
  return t ? { ...apiTask(s, t), ...(from && from !== path ? { renamed: { from: `${s.id}/${from}`, to: `${s.id}/${path}` } } : {}) } : { space: s.id, id: path };
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const limit = (s, n, what) => (s.length > n ? fail(400, `${what} is too long (max ${n} characters)`) : s);
const DUE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;

// Client fields -> engine patch (whitelisted and checked).
function taskFields(body, data, s) {
  const t = {};
  const has = k => Object.prototype.hasOwnProperty.call(body, k);
  if (has('title')) t.title = limit(String(body.title).replace(/\s+/g, ' ').trim() || fail(400, 'title is empty'), 500, 'title');
  if (has('description')) t.description = limit(String(body.description ?? ''), 100000, 'description');
  if (has('projectId')) t.project = findProject(data, body.projectId).path;
  if (has('sectionId')) {
    if (body.sectionId == null) t.section = null;
    else {
      const x = parseSecId(body.sectionId);
      if (!has('projectId')) t.project = x.project;
      if (x.project !== t.project) fail(400, 'section belongs to another project');
      t.section = x.name;
    }
  }
  if (has('parentId')) t.parent = body.parentId == null ? null : findTask(data, body.parentId).path;
  if (has('priority')) t.priority = [1, 2, 3, 4].includes(+body.priority) ? +body.priority : fail(400, 'priority must be 1-4');
  if (has('due')) {
    const d = body.due;
    if (d == null) Object.assign(t, { due: null, repeat: null });
    else if (DUE_RE.test(d.date || '')) Object.assign(t, { due: d.date, repeat: d.recurring && d.string ? limit(String(d.string), 200, 'repeat') : null });
    else fail(400, 'bad due');
  }
  if (has('deadline')) t.deadline = body.deadline == null || DATE_RE.test(body.deadline) ? body.deadline ?? null : fail(400, 'bad deadline');
  if (has('assignee')) { // an email, a list of them, or null / [] for nobody
    const list = Array.isArray(body.assignee) ? body.assignee : body.assignee ? [body.assignee] : [];
    const isMember = e => s.data.space.members.some(m => m.email?.toLowerCase() === String(e).toLowerCase());
    t.assignee = [...new Set(list.map(e => (isMember(e) ? memberLabel(s, e) : fail(400, `assignee ${e} is not a member`))))];
  }
  if (has('source')) {
    const x = body.source;
    t.source = !x ? null : limit(typeof x === 'string' ? x : String(x.url || x.type || ''), 2000, 'source') || null;
  }
  return t;
}

function stateOf(s, role) {
  const cutoff = localStamp(s.data.space.timezone, new Date(Date.now() - 14 * 864e5));
  const d = s.data;
  return {
    id: s.id, role, repo: s.repo, version: s.version,
    name: d.space.name, color: d.space.color, timezone: d.space.timezone,
    members: d.space.members.map(m => ({ email: m.email, name: m.name, role: m.role })),
    projects: d.projects.map(p => apiProject(s, p)),
    sections: d.projects.flatMap(p => apiSections(s, p)),
    tasks: d.tasks.filter(t => !t.done || engine.doneStamp(d, t) > cutoff).map(t => apiTask(s, t)),
    sync: { error: s.sync.error, pending: s.sync.pending, lastPull: s.sync.lastPull },
    problems: s.problems,
  };
}

async function createTask(user, s, body) {
  const n = requestNo(body);
  if (n && s.repo && !body.source) body = { ...body, source: issueUrl(s, n) };
  const path = await s.change(`Add task: ${short(body.title)}`, actor(user, body), (tx, data) => {
    const f = taskFields(body, data, s);
    if (!f.title) fail(400, 'title is required');
    return engine.createTask(tx, data, f);
  });
  return taskOut(s, path);
}

// Projects available to quick-add parsing for a user: [{key, name, space, id, sections}]
function quickAddProjects(user) {
  return user.visible.filter(v => v.role !== 'viewer').flatMap(({ s }) => s.data.projects.map(p => ({
    key: `${s.id}/${p.path}`, name: p.title, space: s.id, id: p.path,
    sections: p.sections.map(name => ({ key: secId(p.path, name), name, id: secId(p.path, name) })),
  })));
}

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });

route('GET', '/api/me', ({ user }) => ({
  email: user.email, name: user.name, github: githubConfigured(), auth: config.auth?.mode || 'cloudflare',
  spaces: user.visible.map(({ s, role }) => ({ id: s.id, name: s.data.space.name, role })),
}));

route('GET', '/api/spaces', async ({ user }) => Promise.all(user.visible.map(async ({ s, role }) => ({
  id: s.id, name: s.data.space.name, color: s.data.space.color, timezone: s.data.space.timezone, role, repo: s.repo,
  members: s.data.space.members.map(m => ({ email: m.email, name: m.name, role: m.role })), problems: s.problems,
  conventions: spaceConventions(await fs.readFile(path.join(s.dir, 'AGENTS.md'), 'utf8').catch(() => '')),
}))));

// The state of what a user sees changes only when a Space reloads (its version moves) or the server
// restarts (BOOT). Clients poll with ?since=<tag>; an unchanged state costs a tiny answer.
const BOOT = Date.now().toString(36);
const stateTag = list => `${BOOT}.${list.map(v => `${v.s.id}:${v.s.version}`).join(',')}`;

route('GET', '/api/state', async ({ user, query }) => {
  const list = user.visible.filter(v => !query.space || v.s.id === query.space);
  await Promise.race([Promise.all(list.map(v => v.s.maybeRefresh())), new Promise(r => setTimeout(r, 3000))]);
  const tag = stateTag(list);
  if (query.since && query.since === tag) return { unchanged: true, tag };
  return { tag, user: { email: user.email, name: user.name }, auth: config.auth?.mode || 'cloudflare', github: githubConfigured(), today: ymd(new Date()), spaces: list.map(v => stateOf(v.s, v.role)) };
});

route('POST', '/api/sync', async ({ user, query }) => {
  await Promise.all(user.visible.filter(v => !query.space || v.s.id === query.space).map(v => v.s.syncNow()));
  return { ok: true };
});

// Tasks
route('GET', '/api/tasks', ({ user, query }) => user.visible
  .filter(v => !query.space || v.s.id === query.space)
  .flatMap(({ s }) => s.data.tasks.filter(t => !t.done && (!query.projectId || t.project === query.projectId)).map(t => apiTask(s, t))));

route('POST', '/api/tasks', ({ user, body }) => {
  const s = access(user, body.space || user.visible.find(v => v.role !== 'viewer')?.s.id, true);
  const { space, ...rest } = body;
  return createTask(user, s, rest);
});

route('GET', '/api/tasks/:space/:id', ({ user, params }) => {
  const s = access(user, params.space);
  return apiTask(s, findTask(s.data, params.id));
});

route('PATCH', '/api/tasks/:space/:id', async ({ user, params, body }) => {
  const s = access(user, params.space, true);
  const t = findTask(s.data, params.id);
  const msg = 'title' in body && body.title !== t.title ? `Rename: ${short(t.title)} → ${short(body.title)}` : `Edit task: ${short(t.title)}`;
  const path = await s.change(msg, actor(user, body), (tx, data) => engine.updateTask(tx, data, params.id, taskFields(body, data, s)));
  return taskOut(s, path, params.id);
});

route('DELETE', '/api/tasks/:space/:id', async ({ user, params, body }) => {
  const s = access(user, params.space, true);
  const deleted = await s.change(`Delete task: ${short(findTask(s.data, params.id).title)}`, actor(user, body), (tx, data) => engine.deleteTask(tx, data, params.id));
  return { deleted };
});

route('POST', '/api/tasks/:space/:id/complete', async ({ user, params, body }) => {
  const s = access(user, params.space, true);
  const r = await s.change(`Complete task: ${short(findTask(s.data, params.id).title)}`, actor(user, body), (tx, data) => engine.completeTask(tx, data, params.id));
  return { ...taskOut(s, r.path), ...(r.previousDate ? { previousDate: r.previousDate } : {}) };
});

route('POST', '/api/tasks/:space/:id/reopen', async ({ user, params, body }) => {
  const s = access(user, params.space, true);
  const path = await s.change(`Reopen task: ${short(findTask(s.data, params.id).title)}`, actor(user, body), (tx, data) => engine.reopenTask(tx, data, params.id, DUE_RE.test(body.previousDate || '') ? body.previousDate : null));
  return taskOut(s, path);
});

route('POST', '/api/tasks/:space/:id/comments', async ({ user, params, body }) => {
  const s = access(user, params.space, true);
  const text = limit(String(body.text || '').trim() || fail(400, 'text is required'), 20000, 'comment');
  const path = await s.change(`Comment on: ${short(findTask(s.data, params.id).title)}`, actor(user, body), (tx, data) => engine.addComment(tx, data, params.id, user.name, text));
  return taskOut(s, path);
});

// Move a task (with its sub-tasks) to another Space: create in one repo, delete in the other.
route('POST', '/api/tasks/:space/:id/move', async ({ user, params, body }) => {
  const from = access(user, params.space, true);
  const to = access(user, body.space, true);
  if (from === to) fail(400, 'use PATCH to move within a space');
  const root = findTask(from.data, params.id);
  const project = projectAt(to.data, body.projectId)?.path || 'inbox';
  const path = await to.change(`Move task from ${from.id}: ${short(root.title)}`, actor(user, body), async tx => {
    const dest = `${project}/${await tx.freeSlug(project, root.path.slice(root.path.lastIndexOf('/') + 1))}`;
    const files = engine.exportTask(from.data, root.path, dest, t => ({ source: t.source || `dodo:${from.id}/${t.path}` }));
    for (const f of files) await tx.write(f.path + '.yaml', f.text);
    return dest;
  });
  await from.change(`Move task to ${to.id}: ${short(root.title)}`, actor(user, body), (tx, data) => engine.deleteTask(tx, data, root.path));
  return { ...apiTask(to, taskAt(to.data, path)), renamed: { from: `${from.id}/${root.path}`, to: `${to.id}/${path}` } };
});

// Several task changes as one commit (for one request, or a cleanup): all of them or none.
// ops: [{op: create|update|complete|reopen|delete|comment, id?, as?, text?, fields?}]. A created task
// can be named with `as` and referred to later as "$name" (in id or fields.parentId).
// dry_run: check everything, change nothing.
const BATCH_OPS = ['create', 'update', 'complete', 'reopen', 'delete', 'comment'];
route('POST', '/api/batch', async ({ user, body }) => {
  const s = access(user, body.space, true);
  const ops = Array.isArray(body.ops) && body.ops.length ? body.ops : fail(400, 'ops must be a non-empty list');
  if (ops.length > 100) fail(400, 'at most 100 operations at once');
  const n = requestNo(body);
  const message = limit(String(body.message || '').replace(/\s+/g, ' ').trim(), 200, 'message') || `${ops.length} task changes`;
  const DRY = Symbol('dry run');
  let results;
  try {
    results = await s.change(message, actor(user, body), async tx => {
      const names = {}, out = [];
      const ref = id => (typeof id === 'string' && id.startsWith('$') ? names[id.slice(1)] || fail(400, `unknown reference ${id}`) : id);
      for (const [i, op] of ops.entries()) {
        try {
          if (!BATCH_OPS.includes(op?.op)) fail(400, `op must be one of ${BATCH_OPS.join(', ')}`);
          const data = s.data; // reloaded after every operation, so later ones see earlier ones
          const fields = { ...(op.fields || {}) };
          if (typeof fields.parentId === 'string') fields.parentId = ref(fields.parentId);
          const id = op.op === 'create' ? null : ref(op.id || fail(400, 'id is required'));
          let r;
          if (op.op === 'create') {
            if (n && s.repo && !fields.source) fields.source = issueUrl(s, n);
            const f = taskFields(fields, data, s);
            if (!f.title) fail(400, 'title is required');
            r = { op: 'create', id: await engine.createTask(tx, data, f) };
            if (op.as) names[String(op.as)] = r.id;
          } else if (op.op === 'update') {
            r = { op: 'update', from: id, id: await engine.updateTask(tx, data, findTask(data, id).path, taskFields(fields, data, s)) };
          } else if (op.op === 'complete') {
            r = { op: 'complete', id: (await engine.completeTask(tx, data, findTask(data, id).path)).path };
          } else if (op.op === 'reopen') {
            r = { op: 'reopen', id: await engine.reopenTask(tx, data, findTask(data, id).path) };
          } else if (op.op === 'delete') {
            r = { op: 'delete', id, deleted: await engine.deleteTask(tx, data, findTask(data, id).path) };
          } else {
            const text = limit(String(op.text || '').trim() || fail(400, 'text is required'), 20000, 'comment');
            r = { op: 'comment', id: await engine.addComment(tx, data, findTask(data, id).path, user.name, text) };
          }
          out.push(r);
          await s.load();
        } catch (e) {
          e.message = `operation ${i + 1} (${op?.op}): ${e.message}`;
          throw e;
        }
      }
      if (body.dry_run) throw Object.assign(new Error('dry run'), { [DRY]: out });
      return out;
    });
  } catch (e) {
    if (e[DRY]) return { dry_run: true, ok: true, results: e[DRY] };
    throw e;
  }
  return { ok: true, results: results.map(r => (r.op === 'delete' ? r : { ...r, task: taskOut(s, r.id) })) };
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

// Projects
function projectFields(body, data) {
  const p = {};
  if ('name' in body) p.title = limit(String(body.name).replace(/\s+/g, ' ').trim() || fail(400, 'name is empty'), 200, 'name');
  if ('color' in body) p.color = COLORS[body.color] ? body.color : fail(400, 'unknown color');
  if ('parentId' in body) p.parent = body.parentId == null ? null : findProject(data, body.parentId).path;
  for (const k of ['favorite', 'collapsed']) if (k in body) p[k] = !!body[k];
  if ('description' in body) p.description = limit(String(body.description || ''), 100000, 'description');
  return p;
}

route('GET', '/api/projects', ({ user, query }) => user.visible.filter(v => !query.space || v.s.id === query.space)
  .flatMap(({ s }) => s.data.projects.map(p => apiProject(s, p))));

route('POST', '/api/projects', async ({ user, body }) => {
  const s = access(user, body.space, true);
  const path = await s.change(`Add project: ${short(body.name)}`, actor(user, body), (tx, data) => {
    const f = projectFields(body, data);
    if (!f.title) fail(400, 'name is required');
    return engine.createProject(tx, data, f);
  });
  return apiProject(s, projectAt(s.data, path));
});

route('PATCH', '/api/projects/:space/:id', async ({ user, params, body }) => {
  const s = access(user, params.space, true);
  const old = findProject(s.data, params.id);
  const msg = 'name' in body && body.name !== old.title ? `Rename project: ${short(old.title)} → ${short(body.name)}` : `Edit project: ${short(old.title)}`;
  const path = await s.change(msg, actor(user, body), (tx, data) => engine.updateProject(tx, data, params.id, projectFields(body, data)));
  return { ...apiProject(s, projectAt(s.data, path)), ...(path !== params.id ? { renamed: { from: `${s.id}/${params.id}`, to: `${s.id}/${path}` } } : {}) };
});

route('DELETE', '/api/projects/:space/:id', async ({ user, params, body }) => {
  const s = access(user, params.space, true);
  const archived = await s.change(`Delete project: ${short(findProject(s.data, params.id).title)}`, actor(user, body), (tx, data) => engine.deleteProject(tx, data, params.id));
  return { deleted: [params.id], archived };
});

// Sections
route('GET', '/api/sections', ({ user, query }) => user.visible.filter(v => !query.space || v.s.id === query.space)
  .flatMap(({ s }) => s.data.projects.filter(p => !query.projectId || p.path === query.projectId).flatMap(p => apiSections(s, p))));

route('POST', '/api/sections', async ({ user, body }) => {
  const s = access(user, body.space, true);
  const name = limit(String(body.name || '').replace(/\s+/g, ' ').trim() || fail(400, 'name is required'), 200, 'name');
  const p = findProject(s.data, body.projectId);
  await s.change(`Add section: ${short(name)}`, actor(user, body), (tx, data) => engine.addSection(tx, data, p.path, name));
  return apiSections(s, projectAt(s.data, p.path)).find(x => x.name === name);
});

route('PATCH', '/api/sections/:space/:id', async ({ user, params, body }) => {
  const s = access(user, params.space, true);
  const x = parseSecId(params.id);
  const name = 'name' in body ? limit(String(body.name).replace(/\s+/g, ' ').trim() || fail(400, 'name is empty'), 200, 'name') : undefined;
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

// Capture box: unstructured input -> a GitHub issue in the Space, created by the bot.
route('POST', '/api/capture', async ({ user, body }) => {
  const s = access(user, body.space, true);
  if (!s.repo) fail(400, 'This space has no GitHub repo configured');
  const text = limit(String(body.text || '').trim() || fail(400, 'text is required'), 50000, 'text');
  const title = String(body.title || '').trim().slice(0, 200) || text.split('\n')[0].slice(0, 80);
  const issue = await createIssue(s.repo, {
    title,
    body: stripMarkers(text) + personFooter(user),
  });
  return { space: s.id, ...issue, next: 'secretary' };
});

// Requests (issues) with whose turn it is: next = secretary | you | none.
async function withNext(s, i) {
  if (i.state !== 'needs-you') return { space: s.id, ...i, next: nextFor(i.state, []) };
  const bot = await botIdentity(s.repo);
  const comments = await recentComments(s.repo, i.number, i.updatedAt);
  const next = nextFor(i.state, comments.map(c => attribute(s, c, bot)));
  return { space: s.id, ...i, next, ...(next === 'secretary' ? { answered: true } : {}) };
}

route('GET', '/api/issues', async ({ user, query }) => {
  const list = user.visible.filter(v => v.s.repo && (!query.space || v.s.id === query.space));
  if (!githubConfigured()) return [];
  const res = await Promise.allSettled(list.map(v => listIssues(v.s.repo).then(is => Promise.all(is.map(i => withNext(v.s, i))))));
  for (const r of res) if (r.status === 'rejected') console.error('issues:', r.reason?.message);
  return res.flatMap(r => (r.status === 'fulfilled' ? r.value : []));
});

function requestSpace(user, id, write = false) {
  const s = access(user, id, write);
  if (!s.repo) fail(400, `Space ${s.id} has no GitHub repo, so it has no requests`);
  if (!githubConfigured()) fail(503, 'GitHub is not configured on the server');
  return s;
}
// [[path]] in a thread post -> a Markdown link to the task or project: in the app when the
// config has publicUrl, else to the file on GitHub. Unknown paths stay as they are.
function linkify(s, text) {
  const base = (config.publicUrl || '').replace(/\/+$/, '');
  return text.replace(/\[\[([^\]\n]+)\]\]/g, (all, ref) => {
    const t = taskAt(s.data, ref), p = !t && projectAt(s.data, ref);
    if (!t && !p) return all;
    const title = (t ? t.title : p.title).replace(/[[\]]/g, '');
    const href = base ? `${base}/#/${t ? 'task' : 'project'}/${encodeURIComponent(s.id)}/${ref.split('/').map(encodeURIComponent).join('/')}`
      : `https://github.com/${s.repo}/blob/HEAD/${ref}${t ? '.yaml' : '/project.yaml'}`;
    return `[${title}](${href})`;
  });
}
const issueNo = n => (/^\d+$/.test(String(n)) ? Number(n) : fail(400, 'bad issue number'));

// One request: the attributed thread, the tasks made from it, the commits that reference it,
// and the Space's own conventions for agents.
route('GET', '/api/issues/:space/:number', async ({ user, params }) => {
  const s = requestSpace(user, params.space);
  const n = issueNo(params.number);
  const [i, bot] = await Promise.all([getIssue(s.repo, n), botIdentity(s.repo)]);
  const messages = [i.post, ...i.comments].map(p => attribute(s, p, bot));
  const url = issueUrl(s, n);
  const agentsMd = await fs.readFile(path.join(s.dir, 'AGENTS.md'), 'utf8').catch(() => '');
  return {
    space: s.id, number: i.number, title: i.title, url: i.url, state: i.state, next: nextFor(i.state, messages),
    createdAt: i.createdAt, updatedAt: i.updatedAt,
    messages,
    attachments: [...new Set(messages.flatMap(m => [...m.text.matchAll(/!\[[^\]]*\]\((https?:[^)\s]+)\)|<img [^>]*src="(https?:[^"]+)"/g)].map(x => x[1] || x[2])))],
    tasks: s.data.tasks.filter(t => t.source === url).map(t => ({ id: t.path, title: t.title, done: !!t.done })),
    commits: (await s.commitsFor(n)).map(c => ({ sha: c.sha.slice(0, 7), subject: c.subject })),
    conventions: spaceConventions(agentsMd),
  };
});

// Reply in the thread as the bot: signed as the secretary for agents, as the person in the app.
// state (optional) moves the label: an agent asking a question sets needs-you.
route('POST', '/api/issues/:space/:number/comments', async ({ user, params, body }) => {
  const s = requestSpace(user, params.space, true);
  const n = issueNo(params.number);
  const text = limit(stripMarkers(String(body.text || '')).trim() || fail(400, 'text is required'), 50000, 'text');
  const r = await commentOnIssue(s.repo, n, linkify(s, text) + footerFor(user));
  if (body.state) await setIssueState(s.repo, n, body.state);
  return { ok: true, url: r.url, ...(body.state ? { state: body.state } : {}) };
});

route('POST', '/api/issues/:space/:number/state', async ({ user, params, body }) => {
  const s = requestSpace(user, params.space, true);
  const state = STATES.includes(body.state) ? body.state : fail(400, `state must be one of ${STATES.join(', ')}`);
  await setIssueState(s.repo, issueNo(params.number), state, { reopen: true });
  return { ok: true, state };
});

// Done: push, then post the summary with links to the commits that reference the issue, and close.
route('POST', '/api/issues/:space/:number/close', async ({ user, params, body }) => {
  const s = requestSpace(user, params.space, true);
  const n = issueNo(params.number);
  const summary = limit(stripMarkers(String(body.summary || '')).trim() || fail(400, 'summary is required'), 50000, 'summary');
  await s.syncNow();
  if (s.sync.error) fail(502, `Could not push the changes first: ${s.sync.error}`);
  const commits = await s.commitsFor(n);
  const list = commits.map(c => `- [\`${c.sha.slice(0, 7)}\`](https://github.com/${s.repo}/commit/${c.sha}) ${c.subject}`).join('\n');
  const r = await commentOnIssue(s.repo, n, linkify(s, summary) + (list ? `\n\n**Changes**\n${list}` : '') + footerFor(user));
  await setIssueState(s.repo, n, null, { close: true });
  return { ok: true, url: r.url, commits: commits.length };
});

// ---------- http ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

// "private": proxies (Cloudflare) must not cache or rewrite it; browsers revalidate every time,
// so an update reaches everyone on the next load.
const NO_CACHE = 'private, no-cache';

// index.html with ?v=<mtime> on app.js / app.css and an import map that does the same for every
// module, so a browser (or proxy) holding old copies loads the new code after an update.
async function versionedIndex() {
  const v = async rel => Math.floor((await fs.stat(path.join(PUBLIC, rel))).mtimeMs).toString(36);
  const modules = ['app.js', ...(await fs.readdir(path.join(PUBLIC, 'js'))).map(f => 'js/' + f), ...(await fs.readdir(path.join(PUBLIC, 'lib'))).map(f => 'lib/' + f)].filter(f => f.endsWith('.js'));
  const imports = {};
  for (const m of modules) imports['/' + m] = `/${m}?v=${await v(m)}`;
  const html = await fs.readFile(path.join(PUBLIC, 'index.html'), 'utf8');
  return html
    .replace('href="app.css"', `href="/app.css?v=${await v('app.css')}"`)
    .replace('<script type="module" src="app.js"></script>', `<script type="importmap">${JSON.stringify({ imports })}</script>\n<script type="module" src="${imports['/app.js']}"></script>`);
}

// Content Security Policy: only our own scripts (the two inline ones by hash), no external
// requests of any kind, so hostile task text cannot load or leak anything.
function csp(html) {
  const hashes = [...html.matchAll(/<script(?: type="importmap")?>([\s\S]*?)<\/script>/g)]
    .map(m => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`);
  return [
    "default-src 'self'", `script-src 'self' ${hashes.join(' ')}`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
    "connect-src 'self'", "font-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; ');
}

async function serveStatic(req, res, pathname) {
  if (pathname === '/custom.css') { // the host's own style overrides, next to the config (not in Space repos)
    const css = await fs.readFile(path.join(path.dirname(configPath), 'custom.css'), 'utf8').catch(() => '');
    res.writeHead(200, { 'content-type': TYPES['.css'], 'cache-control': NO_CACHE });
    return res.end(css);
  }
  let file = path.normalize(path.join(PUBLIC, decodeURIComponent(pathname)));
  if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  let stat;
  try {
    stat = await fs.stat(file);
    if (stat.isDirectory()) { file = path.join(file, 'index.html'); stat = await fs.stat(file); }
  } catch {
    file = path.join(PUBLIC, 'index.html'); // SPA fallback
    stat = await fs.stat(file);
  }
  if (file === path.join(PUBLIC, 'index.html')) { // versioned asset URLs: never run stale cached code
    const html = await versionedIndex();
    res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': NO_CACHE, 'content-security-policy': csp(html) });
    return res.end(html);
  }
  const modified = new Date(Math.floor(stat.mtimeMs / 1000) * 1000);
  const headers = { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': NO_CACHE, 'last-modified': modified.toUTCString() };
  const since = Date.parse(req.headers['if-modified-since'] || '');
  if (since >= modified.getTime()) { res.writeHead(304, headers); return res.end(); }
  res.writeHead(200, headers);
  res.end(await fs.readFile(file));
}

async function readText(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 2 << 20) fail(413, 'Body too large'); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}
async function readBody(req) {
  const text = await readText(req);
  if (!text) return {};
  try { return JSON.parse(text); } catch { fail(400, 'Invalid JSON'); }
}
async function readForm(req) {
  const text = await readText(req);
  return /^application\/json\b/i.test(req.headers['content-type'] || '') ? JSON.parse(text || '{}') : Object.fromEntries(new URLSearchParams(text));
}

// Run an API route for a user. Used by HTTP requests and, in-process, by the remote MCP.
async function dispatch(user, method, pathname, query, body) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = r.re.exec(pathname);
    if (!m) continue;
    const params = Object.fromEntries(Object.entries(m.groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
    return r.handler({ user, params, body, query });
  }
  fail(404, 'Not found');
}

// The remote MCP's view of the API: the same routes and checks, as the token's person and client.
const inProcessApi = user => async (method, url, body) => {
  const u = new URL(url, 'http://x');
  try {
    const out = await dispatch(user, method, u.pathname, Object.fromEntries(u.searchParams), method === 'GET' ? {} : body || {});
    return JSON.parse(JSON.stringify(out ?? null)); // the same shape as over HTTP
  } catch (e) {
    if (!e.status || e.status >= 500) console.error(e);
    throw new Error(e.status && e.status < 500 ? e.message : 'Server error (see the server log)');
  }
};

// The public base URL of this request: publicUrl when it is that host, else what the request says.
function baseUrl(req) {
  const pub = (config.publicUrl || '').replace(/\/+$/, '');
  if (pub && new URL(pub).host === req.headers.host) return pub;
  return `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host}`;
}
// Form posts from a page with no-referrer carry "Origin: null": then trust Sec-Fetch-Site, which the browser sets.
const sameOrigin = req => {
  const o = req.headers.origin, site = req.headers['sec-fetch-site'];
  if (!o) return !site || site === 'same-origin' || site === 'none';
  if (o === 'null') return site === 'same-origin';
  try { return new URL(o).host === req.headers.host; } catch { return false; }
};

// /mcp (Streamable HTTP, JSON responses only), OAuth endpoints and their metadata.
async function serveMcpAndOAuth(req, res, url) {
  const json = (status, obj, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }); res.end(JSON.stringify(obj)); };
  const base = baseUrl(req);
  const p = url.pathname;
  const oauthFail = e => (e.oauth ? json(e.status, { error: e.oauth, error_description: e.message }) : Promise.reject(e));

  if (p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp') {
    return json(200, { resource: `${base}/mcp`, authorization_servers: [base], bearer_methods_supported: ['header'], scopes_supported: ['dodo'], resource_name: 'dodo' });
  }
  if (p === '/.well-known/oauth-authorization-server' || p === '/.well-known/oauth-authorization-server/mcp') return json(200, oauth.metadata(base));

  if (p === '/oauth/register') {
    if (req.method !== 'POST') return json(405, { error: 'POST only' }, { allow: 'POST' });
    try { return json(201, oauth.register(await readBody(req))); } catch (e) { return oauthFail(e); }
  }
  if (p === '/oauth/token') {
    if (req.method !== 'POST') return json(405, { error: 'POST only' }, { allow: 'POST' });
    try { return json(200, oauth.token(await readForm(req))); } catch (e) { return oauthFail(e); }
  }
  if (p === '/oauth/authorize') {
    const page = (status, html, extraCsp = '') => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'same-origin',
        'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self' ${extraCsp}; frame-ancestors 'none'; base-uri 'none'` });
      res.end(html);
    };
    const problem = msg => page(400, `<!DOCTYPE html><meta charset="utf-8"><title>dodo</title><p style="font:16px system-ui;margin:20vh auto;max-width:28rem">${msg.replace(/[<>&]/g, '')}</p>`);
    const user = userFor(await browserUser(req));
    if (!user) return problem('Sign in to dodo first (as a member of a Space), then try connecting again.');
    if (req.method === 'GET') {
      let r;
      try { r = oauth.startAuthorize(Object.fromEntries(url.searchParams)); } catch (e) {
        if (e.direct || !e.oauth) return problem(e.message);
        const back = new URL(url.searchParams.get('redirect_uri'));
        back.searchParams.set('error', e.oauth); back.searchParams.set('error_description', e.message);
        if (url.searchParams.get('state') != null) back.searchParams.set('state', url.searchParams.get('state'));
        res.writeHead(302, { location: back.toString() }); return res.end();
      }
      const redirect = url.searchParams.get('redirect_uri');
      return page(200, consentPage({ id: r.id, client: r.client, user, redirect }), new URL(redirect).origin);
    }
    if (req.method === 'POST') {
      if (!sameOrigin(req)) return problem('Cross-site request');
      const form = await readForm(req);
      let to;
      try { to = oauth.finishAuthorize(String(form.id || ''), user.email, form.decision === 'allow'); } catch (e) { return problem(e.message); }
      res.writeHead(302, { location: to, 'cache-control': 'no-store' }); return res.end();
    }
    return json(405, { error: 'GET or POST' });
  }

  if (p === '/mcp') {
    if (req.method !== 'POST') return json(405, { error: 'This MCP endpoint answers POST with JSON (no event stream)' }, { allow: 'POST' });
    if (!sameOrigin(req)) return json(403, { error: 'Cross-site request' });
    const auth = req.headers.authorization || '';
    const who = auth.startsWith('Bearer ') ? apiTokens.get(sha256(auth.slice(7).trim())) || oauth.verify(auth.slice(7).trim()) : null;
    const user = userFor(who);
    if (!user) {
      return json(who ? 403 : 401, { error: who ? `${who.email} has no access to any space` : 'Sign in with OAuth' },
        { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource", scope="dodo"` });
    }
    let msg;
    try { msg = JSON.parse((await readText(req)) || 'null'); } catch { return json(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    const handle = createMcp({ api: inProcessApi(user) });
    if (Array.isArray(msg)) {
      const out = (await Promise.all(msg.map(handle))).filter(Boolean);
      if (!out.length) { res.writeHead(202); return res.end(); }
      return json(200, out);
    }
    const out = await handle(msg);
    if (!out) { res.writeHead(202); return res.end(); }
    return json(200, out);
  }
  return false;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-frame-options', 'DENY');
  const send = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
  try {
    if (/^\/(mcp|oauth\/|\.well-known\/oauth-)/.test(url.pathname)) {
      if ((await serveMcpAndOAuth(req, res, url)) !== false) return;
    }
    if (!url.pathname.startsWith('/api/')) return await serveStatic(req, res, url.pathname);
    const who = await authenticate(req);
    const user = userFor(who);
    if (!user) return send(who ? 403 : 401, { error: who ? `${who.email} has no access to any space` : 'Not signed in' });
    if (req.method !== 'GET') { // CSRF: browsers can only send JSON cross-site after a CORS preflight we never allow
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) fail(415, 'Use application/json');
      if (!sameOrigin(req)) fail(403, 'Cross-site request');
    }
    const body = req.method === 'GET' ? {} : await readBody(req);
    return send(200, await dispatch(user, req.method, url.pathname, Object.fromEntries(url.searchParams), body));
  } catch (e) {
    if (!e.status || e.status >= 500) console.error(e);
    if (!res.headersSent) send(e.status || 500, { error: e.status && e.status < 500 ? e.message : 'Server error (see the server log)' });
  }
});

if ((config.auth?.mode || 'cloudflare') === 'cloudflare' && !(config.auth?.teamDomain && config.auth?.aud)) {
  console.warn('auth.mode is "cloudflare" but auth.teamDomain / auth.aud are not set: every request will be rejected.');
}
const port = Number(process.env.PORT || config.port || 8787);
const host = process.env.HOST || config.host || '127.0.0.1'; // behind Cloudflare Tunnel: keep it on localhost
server.listen(port, host, () => {
  console.log(`dodo on http://${host}:${port}  (${spaces.length} space${spaces.length === 1 ? '' : 's'}: ${spaces.map(s => s.id).join(', ')}; auth: ${config.auth?.mode || 'cloudflare'})`);
});

// Background sync every 45 s; once a day, done tasks older than 14 days go to archive/.
let archivedOn = null;
setInterval(() => {
  spaces.forEach(s => s.maybeRefresh(40000));
  oauth.sweep();
  const today = ymd(new Date());
  if (archivedOn === today) return;
  archivedOn = today;
  for (const s of spaces) {
    s.change('Archive done tasks', null, (tx, data) => engine.archiveDone(tx, data))
      .catch(e => console.error(`[${s.id}] archive failed: ${e.message}`));
  }
}, 45000).unref();
