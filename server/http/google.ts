// Google accounts. /google shows every member their reminders connection (Google Tasks: their own
// account, server/reminders.ts) and, for an owner of a Space, the connected accounts and the
// calendars each sees (with the ids to put in data/config.json `calendars`). /google/connect starts
// the consent (?tasks=1: Google Tasks, for anyone; else calendars, owners only), /google/callback
// finishes it.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { browserUser, userFor } from '../identity.ts';
import { baseUrl } from './io.ts';
import { TASKS_SCOPES } from '../google.ts';
import type { App } from '../types.ts';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);


export async function serveGoogle(app: App, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const page = (status: number, body: string): void => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" });
    res.end(`<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Google · dodo</title>
      <body style="font:15px/1.5 system-ui;margin:6vh auto;max-width:44rem;padding:0 16px"><!--email_off-->${body}<!--/email_off--></body>`);
    // email_off: Cloudflare would hide the addresses (account emails, calendar ids) behind a script, which this page's CSP does not run
  };
  const user = userFor(app, await browserUser(app, req));
  if (!user) return page(401, '<p>Sign in to dodo first.</p>');
  const owner = user.visible.some(v => v.role === 'owner');
  if (!app.google.configured()) return page(200, `<h1>Google</h1><p>Not set up: create an OAuth client (type "Web application") in Google Cloud,
    with <code>${esc(baseUrl(app.config, req))}/google/callback</code> as its redirect URI, download its JSON and name the file in
    <code>data/config.json</code> as <code>"google": { "clientFile": "…" }</code>. Then restart dodo.</p>`);
  const redirect = `${baseUrl(app.config, req)}/google/callback`;
  try {
    if (url.pathname === '/google/connect') {
      const tasks = url.searchParams.get('tasks') === '1';
      if (!tasks && !owner) return page(403, '<p>Only an owner of a Space can connect calendars.</p>');
      res.writeHead(302, { location: await app.google.authUrl(redirect, user.email, tasks ? TASKS_SCOPES : undefined), 'cache-control': 'no-store' });
      return void res.end();
    }
    if (url.pathname === '/google/callback') {
      const err = url.searchParams.get('error');
      if (err) return page(400, `<p>Google said: ${esc(err)}. <a href="/google">Back</a></p>`);
      await app.google.finish(url.searchParams.get('code') || '', url.searchParams.get('state') || '', user.email);
      app.reminders.soon(0);
      res.writeHead(302, { location: '/google', 'cache-control': 'no-store' });
      return void res.end();
    }
    if (url.pathname !== '/google') return page(404, '<p>Not found.</p>');
    const mine = await app.google.tasksAccount(user.email);
    const tasksHtml = `<h1>Reminders</h1><p>A task with your bell is put into your Google Tasks with a date and a time, so Google
      reminds you on your phone and shows it in Google Calendar. Ticking it there completes it in dodo.</p>
      ${mine ? `<p>Connected: <b>${esc(mine)}</b>. <a href="/google/connect?tasks=1">Connect again</a> (another account, or if reminders stopped).</p>`
        : `<p><a href="/google/connect?tasks=1"><b>Connect Google Tasks</b></a>: sign in with your own Google account. Google may say that it has not
          verified dodo: choose Advanced, then go on to dodo.</p>`}
      <p><a href="/">Back to dodo</a></p>`;
    if (!owner) return page(200, tasksHtml);
    const accounts = await app.google.accounts();
    const used = app.config.calendars || [];
    let html = tasksHtml + `<h1>Calendars</h1><p>Connected accounts and the calendars they see. To sync a calendar into a Space, add it to
      <code>calendars</code> in <code>data/config.json</code>, e.g.
      <code>{ "space": "family", "id": "family", "google": { "account": "…", "calendar": "…" } }</code>, and restart dodo.</p>`;
    for (const a of accounts) {
      html += `<h2 style="font-size:17px">${esc(a.email)}</h2>`;
      try {
        const cals = await app.google.calendars(a.email);
        html += `<table style="border-collapse:collapse;width:100%">${cals.map(c => {
          const synced = used.find(u => u.google?.account === a.email && u.google.calendar === c.id);
          return `<tr style="border-top:1px solid #ddd"><td style="padding:4px 8px 4px 0">${esc(c.summary)}${c.primary ? ' <small>(primary)</small>' : ''}${synced ? ` <b>→ ${esc(synced.space)}/${esc(synced.id)}</b>` : ''}</td>
            <td style="padding:4px 0"><code style="font-size:12px;word-break:break-all">${esc(c.id)}</code></td></tr>`;
        }).join('')}</table>`;
      } catch (e) { html += `<p style="color:#b00">${esc((e as Error).message)}</p>`; }
    }
    html += `<p style="margin-top:24px"><a href="/google/connect">Connect ${accounts.length ? 'another' : 'a'} Google account</a> (read-only access to its calendars)</p>`;
    return page(200, html);
  } catch (e) {
    return page(400, `<p>${esc((e as Error).message)}</p><p><a href="/google">Back</a></p>`);
  }
}
