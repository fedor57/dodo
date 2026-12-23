// Signing in to Google accounts. /google/connect starts the consent (?tasks=1: Google Tasks, for
// anyone, their own account; else calendars, owners only), /google/callback finishes it. Both end in
// the app's Settings page (ui/settings.ts), which shows what is connected.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ownsASpace } from '../api/routes/connections.ts';
import { browserUser, userFor } from '../identity.ts';
import { baseUrl } from './io.ts';
import { TASKS_SCOPES } from '../google.ts';
import type { App } from '../types.ts';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export async function serveGoogle(app: App, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  // Only for problems; everything else goes back to the app.
  const problem = (status: number, text: string): void => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" });
    res.end(`<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Google · dodo</title>
      <body style="font:15px/1.5 system-ui;margin:6vh auto;max-width:44rem;padding:0 16px"><p>${esc(text)}</p><p><a href="/#/settings">Back to Settings</a></p></body>`);
  };
  const go = (location: string): void => { res.writeHead(302, { location, 'cache-control': 'no-store' }); res.end(); };
  const user = userFor(app, await browserUser(app, req));
  if (!user) return problem(401, 'Sign in to dodo first.');
  if (url.pathname === '/google') return go('/#/settings/reminders'); // the page before Settings
  if (!user.google.configured()) return problem(400, 'Google is not set up on this server.');
  const redirect = `${baseUrl(app.config, req)}/google/callback`;
  try {
    if (url.pathname === '/google/connect') {
      const tasks = url.searchParams.get('tasks') === '1';
      if (!tasks && !ownsASpace(user)) return problem(403, 'Only an owner of a Space can connect calendars.');
      return go(await user.google.authUrl(redirect, tasks ? TASKS_SCOPES : undefined));
    }
    if (url.pathname === '/google/callback') {
      const err = url.searchParams.get('error');
      if (err) return problem(400, `Google said: ${err}.`);
      const { tasks } = await user.google.finish(url.searchParams.get('code') || '', url.searchParams.get('state') || '');
      user.reminders.soon(0);
      return go(`/#/settings/${tasks ? 'reminders' : 'calendars'}`);
    }
    return problem(404, 'Not found.');
  } catch (e) {
    return problem(400, (e as Error).message);
  }
}
