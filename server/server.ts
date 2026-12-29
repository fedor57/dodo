// dodo web server: static UI + JSON API over the Space repos, and the remote MCP.
// Usage: node server/server.ts [config.json]   (default: $DODO_CONFIG or data/config.json)
// This file only wires the parts together; each part has its own module:
//   config.ts (the config), identity.ts (who is asking), api/ (the JSON API: routes, input checks,
//   shapes), http/ (static files, bodies, the MCP + OAuth endpoints).
import http from 'node:http';
import path from 'node:path';
import { loadConfig, authMode } from './config.ts';
import { connectSpaces } from './goals.ts';
import { openSpaces } from './store.ts';
import { tokenFor, githubConfigured } from './github.ts';
import { OAuth } from './oauth.ts';
import { Google } from './google.ts';
import { syncCalendars } from './calendar.ts';
import { Reminders } from './reminders.ts';
import { serveGoogle } from './http/google.ts';
import { serveBoard } from './http/board.ts';
import { Weather } from './weather.ts';
import { Events } from './events.ts';
import { Lights } from './light.ts';
import { Assistants } from './assistants.ts';
import { authenticate, tokenTable, userFor } from './identity.ts';
import { errorReply, fail } from './errors.ts';
import * as engine from './engine.ts';
import { createRouter } from './api/router.ts';
import { stateRoutes } from './api/routes/state.ts';
import { taskRoutes } from './api/routes/tasks.ts';
import { completedRoutes } from './api/routes/completed.ts';
import { batchRoutes } from './api/routes/batch.ts';
import { goalRoutes } from './api/routes/goals.ts';
import { planRoutes } from './api/routes/plans.ts';
import { messageRoutes } from './api/routes/messages.ts';
import { eventRoutes } from './api/routes/events.ts';
import { projectRoutes } from './api/routes/projects.ts';
import { sectionRoutes } from './api/routes/sections.ts';
import { dueRoutes } from './api/routes/due.ts';
import { issueRoutes } from './api/routes/issues.ts';
import { assistantRoutes } from './api/routes/assistant.ts';
import { connectionRoutes } from './api/routes/connections.ts';
import { reminderRoutes } from './api/routes/reminders.ts';
import { readBody, sameOrigin, sendJson } from './http/io.ts';
import { buildUiOnStart, serveStatic } from './http/static.ts';
import { serveMcpAndOAuth } from './http/mcp.ts';
import { ymd } from '../shared/dates.ts';
import type { App } from './types.ts';

// Start in this order: config, Spaces, routes, UI build, listen.
const { config, configPath } = await loadConfig();
const spaces = await openSpaces(config, { gitAuthor: config.gitAuthor, tokenFor: githubConfigured() ? tokenFor : null });
const google = new Google(path.join(path.dirname(configPath), 'google-tokens.json'), config.google?.clientFile ? path.resolve(path.dirname(configPath), config.google.clientFile.replace(/^~(?=\/)/, process.env.HOME || '~')) : null);
// Reminders through Google Tasks: a pass soon after every commit, and every 3 minutes for changes
// made in Google or pulled from the Spaces' remotes.
const reminders = Reminders.forGoogle(google, {
  spaces, on: !config.reminders?.off, baseUrl: config.publicUrl || `http://localhost:${config.port || 8787}`,
  stateFile: path.resolve(path.dirname(configPath), config.reminders?.stateFile || 'reminders.json'),
});
const app: App = { config, configPath, spaces, weather: new Weather(), events: new Events(), oauth: new OAuth(path.join(path.dirname(configPath), 'oauth.json')), apiTokens: tokenTable(config),
  google, reminders, assistants: new Assistants(path.join(path.dirname(configPath), 'assistants.json')) };
connectSpaces(spaces);
for (const s of spaces) s.onCommit = () => reminders.soon();
// The boards' frontlights: only a listener; without config.lights it never acts.
new Lights(config.lights ?? []).listen(app.events);

const router = createRouter();
for (const routes of [stateRoutes, taskRoutes, completedRoutes, batchRoutes, planRoutes, goalRoutes, messageRoutes, eventRoutes, projectRoutes, sectionRoutes, dueRoutes, issueRoutes, assistantRoutes, connectionRoutes, reminderRoutes]) routes(router); // never the app: a route has only its user (types.ts)

await buildUiOnStart(app);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://x');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-frame-options', 'DENY');
  try {
    if (/^\/(mcp|oauth\/|\.well-known\/oauth-)/.test(url.pathname)) {
      if ((await serveMcpAndOAuth(app, router, req, res, url)) !== false) return;
    }
    if (url.pathname === '/google' || url.pathname.startsWith('/google/')) return await serveGoogle(app, req, res, url);
    if (url.pathname === '/board' || url.pathname.startsWith('/board/')) return await serveBoard(app, req, res, url);
    if (!url.pathname.startsWith('/api/')) return await serveStatic(app, req, res, url.pathname);
    const who = await authenticate(app, req);
    const user = userFor(app, who);
    if (!user) return sendJson(res, who ? 403 : 401, { error: who ? `${who.email} has no access to any space` : 'Not signed in' });
    if (req.method !== 'GET') { // CSRF: browsers can only send JSON cross-site after a CORS preflight we never allow
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) fail(415, 'Use application/json');
      if (!sameOrigin(req)) fail(403, 'Cross-site request');
    }
    const body = req.method === 'GET' ? {} : await readBody(req);
    return sendJson(res, 200, await router.dispatch(user, req.method || 'GET', url.pathname, Object.fromEntries(url.searchParams), body));
  } catch (e) {
    const { status, message } = errorReply(e);
    if (!res.headersSent) sendJson(res, status, { error: message });
  }
});

if (authMode(config) === 'cloudflare' && !(config.auth?.teamDomain && config.auth?.aud)) {
  console.warn('auth.mode is "cloudflare" but auth.teamDomain / auth.aud are not set: every request will be rejected.');
}
const port = Number(process.env.PORT || config.port || 8787);
const host = process.env.HOST || config.host || '127.0.0.1'; // behind Cloudflare Tunnel: keep it on localhost
server.listen(port, host, () => {
  console.log(`dodo on http://${host}:${port}  (${spaces.length} space${spaces.length === 1 ? '' : 's'}: ${spaces.map(s => s.id).join(', ')}; auth: ${authMode(config)})`);
});

// Background sync every 45 s; once a day, done tasks older than 14 days go to archive/.
let archivedOn: string | null = null;
setInterval(() => {
  spaces.forEach(s => s.maybeRefresh(40000));
  app.oauth.sweep();
  const today = ymd(new Date());
  if (archivedOn === today) return;
  archivedOn = today;
  for (const s of spaces) {
    s.change('Archive done tasks', null, (tx, data) => engine.archiveDone(tx, data))
      .catch(e => console.error(`[${s.id}] archive failed: ${(e as Error).message}`));
  }
}, 45000).unref();

setTimeout(() => reminders.soon(0), 8000).unref();
setInterval(() => reminders.soon(0), 3 * 60000).unref();

// Calendars (config `calendars`): shortly after start, then every 15 minutes.
setTimeout(() => void syncCalendars(app, null, 0), 5000).unref();
setInterval(() => void syncCalendars(app, null, 14 * 60000), 15 * 60000).unref();
