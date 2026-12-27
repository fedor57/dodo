// The remote MCP: /mcp (Streamable HTTP, JSON responses only), the OAuth endpoints that sign its
// clients in (register, authorize with a consent page, token) and their metadata.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { consentPage, type OAuthError, type DirectError } from '../oauth.ts';
import { browserUser, tokenOwner, userFor } from '../identity.ts';
import { inProcessApi, type Router } from '../api/router.ts';
import { baseUrl, readBody, readForm, readText, sameOrigin, sendJson } from './io.ts';
import { createMcp } from '../../mcp/tools.ts';
import { stepDone, stepOf } from '../../mcp/steps.ts';
import type { App, User } from '../types.ts';
import type { RpcResponse } from '../../mcp/rpc.ts';

type RpcReply = RpcResponse | null;

/** One line per remote MCP call, so a run by an outside agent can be followed in the log:
 * who called (the OAuth client's own name), the tool, a word about what it touched, and how it ended. */
function logCall(user: User, msg: unknown, out: RpcReply, ms: number): void {
  const m = (typeof msg === 'object' && msg !== null ? msg : {}) as { method?: unknown; params?: { name?: unknown; arguments?: unknown } };
  if (m.method !== 'tools/call' && m.method !== 'initialize') return; // tools/list, ping: noise
  const name = m.method === 'initialize' ? 'initialize' : String(m.params?.name || '?');
  const args = (typeof m.params?.arguments === 'object' && m.params.arguments !== null ? m.params.arguments : {}) as Record<string, unknown>;
  const about = ['title', 'id', 'space', 'topic', 'number'].flatMap(k => (typeof args[k] === 'string' || typeof args[k] === 'number' ? [`${k}=${String(args[k]).slice(0, 40)}`] : []));
  const result = out && 'result' in out && typeof out.result === 'object' && out.result !== null ? out.result as { isError?: unknown } : null;
  const how = out && 'error' in out ? 'rpc error' : result?.isError ? 'error' : 'ok';
  console.log(`mcp ${user.client || 'app'} [${user.email}] ${name}${about.length ? ' ' + about.join(' ') : ''}: ${how} ${ms}ms`);
}

/** Answer /mcp, /oauth/* and /.well-known/oauth-*; false when the path is none of them. */
export async function serveMcpAndOAuth(app: App, router: Router, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void | false> {
  const { oauth } = app;
  const json = (status: number, obj: unknown, headers: Record<string, string> = {}): void => sendJson(res, status, obj, headers);
  const base = baseUrl(app.config, req);
  const p = url.pathname;
  const oauthFail = (e: unknown): void | Promise<never> => {
    const err = e as Partial<OAuthError>;
    return err.oauth ? json(err.status ?? 400, { error: err.oauth, error_description: err.message }) : Promise.reject(e);
  };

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
    const page = (status: number, html: string, extraCsp = ''): void => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'same-origin',
        'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self' ${extraCsp}; frame-ancestors 'none'; base-uri 'none'` });
      res.end(html);
    };
    const problem = (msg: string): void => page(400, `<!DOCTYPE html><meta charset="utf-8"><title>dodo</title><p style="font:16px system-ui;margin:20vh auto;max-width:28rem">${msg.replace(/[<>&]/g, '')}</p>`);
    const user = userFor(app, await browserUser(app, req));
    if (!user) return problem('Sign in to dodo first (as a member of a Space), then try connecting again.');
    if (req.method === 'GET') {
      let r;
      try { r = oauth.startAuthorize(Object.fromEntries(url.searchParams)); } catch (e) {
        const err = e as Partial<OAuthError & DirectError>;
        if (err.direct || !err.oauth) return problem(String(err.message));
        // startAuthorize checked redirect_uri before it reports an error there
        const back = new URL(url.searchParams.get('redirect_uri')!);
        back.searchParams.set('error', err.oauth); back.searchParams.set('error_description', String(err.message));
        if (url.searchParams.get('state') != null) back.searchParams.set('state', url.searchParams.get('state')!);
        res.writeHead(302, { location: back.toString() }); res.end(); return;
      }
      const redirect = url.searchParams.get('redirect_uri')!; // checked by startAuthorize
      return page(200, consentPage({ id: r.id, client: r.client, user, redirect }), new URL(redirect).origin);
    }
    if (req.method === 'POST') {
      if (!sameOrigin(req)) return problem('Cross-site request');
      const form = await readForm(req);
      let to;
      try { to = oauth.finishAuthorize(String(form.id || ''), user.email, form.decision === 'allow'); } catch (e) { return problem((e as Error).message); }
      res.writeHead(302, { location: to, 'cache-control': 'no-store' }); res.end(); return;
    }
    return json(405, { error: 'GET or POST' });
  }

  if (p === '/mcp') {
    if (req.method !== 'POST') return json(405, { error: 'This MCP endpoint answers POST with JSON (no event stream)' }, { allow: 'POST' });
    // No Origin check: hosted MCP clients (Meta Muse and others) may send their own, and /mcp never uses
    // cookies, so only a bearer token gets in. Without one the answer is always 401 with the
    // resource metadata, which is how a client learns to sign in.
    const who = tokenOwner(app, req);
    const user = userFor(app, who);
    if (!user) {
      console.log(`mcp refused: ${who ? `${who.client || 'a client'} for ${who.email}: no space` : 'no or expired token'}`);
      return json(who ? 403 : 401, { error: who ? `${who.email} has no access to any space` : 'Sign in with OAuth' },
        { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource", scope="dodo"` });
    }
    let msg: unknown;
    try { msg = JSON.parse((await readText(req)) || 'null'); } catch { return json(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    const rpc = createMcp({ api: inProcessApi(router, user) });
    const handle = async (m: unknown) => { // each tool call is a step of the person's running assistant, if any
      const started = Date.now();
      const step = stepOf(m);
      if (!step) { const out = await rpc(m); logCall(user, m, out, Date.now() - started); return out; }
      const finish = user.assistant.step(step);
      let out: Awaited<ReturnType<typeof rpc>> = null;
      try { out = await rpc(m); return out; } finally { finish(stepDone(m, out)); logCall(user, m, out, Date.now() - started); }
    };
    if (Array.isArray(msg)) {
      const out = (await Promise.all(msg.map(handle))).filter(Boolean);
      if (!out.length) { res.writeHead(202); res.end(); return; }
      return json(200, out);
    }
    const out = await handle(msg);
    if (!out) { res.writeHead(202); res.end(); return; }
    return json(200, out);
  }
  return false;
}
