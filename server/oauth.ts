// OAuth 2.1 for the remote MCP endpoint (/mcp), as the MCP authorization spec describes:
// dodo is its own authorization server. Clients register themselves (dynamic client registration),
// the person approves on a consent page that sits behind the normal sign-in (Cloudflare Access),
// and the client gets short-lived access tokens plus a refresh token. Public clients only, PKCE S256.
//
// State: one JSON file next to the config (only token hashes, never tokens). Delete a client's
// entries, or the whole file, to revoke.
import crypto from 'node:crypto';
import fs from 'node:fs';

const ACCESS_TTL = 3600e3;          // 1 hour
const REFRESH_TTL = 90 * 864e5;     // 90 days, rotated on every use
const CODE_TTL = 5 * 60e3;
const PENDING_TTL = 10 * 60e3;

/** A registered client (public: no secret). */
interface Client { name: string; redirect_uris: string[]; created: string }
/** A token as stored: only its hash. */
interface StoredToken { sha256: string; kind: 'access' | 'refresh'; client_id: string; email: string; exp: number }
/** The state file. */
interface Db { clients: Partial<Record<string, Client>>; tokens: StoredToken[] }
interface Code { client_id: string; redirect_uri: string; challenge: string; email: string; exp: number }
interface Pending { client_id: string; redirect_uri: string; challenge: string; state: string | undefined; exp: number }

/** POST /oauth/register (JSON, from the client: anything). */
export interface RegisterRequest { redirect_uris?: unknown; client_name?: unknown }
/** GET /oauth/authorize, its query. */
export interface AuthorizeQuery {
  client_id?: string; redirect_uri?: string; response_type?: string;
  code_challenge?: string; code_challenge_method?: string; state?: string;
}
/** POST /oauth/token (a form). */
export interface TokenRequest {
  grant_type?: string; client_id?: string; code?: string; redirect_uri?: string;
  code_verifier?: string; refresh_token?: string;
}
export interface TokenResponse { access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string; scope: string }

/** An error to send back to the OAuth client: `oauth` is the RFC 6749 error code, `status` the HTTP status. */
export interface OAuthError extends Error { oauth: string; status: number }
/** An /authorize error that can't be sent back to the client (bad client or redirect): shown to the person. */
export interface DirectError extends Error { direct: true }

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const random = () => crypto.randomBytes(32).toString('base64url');
const b64sha = (s: string) => crypto.createHash('sha256').update(s).digest('base64url');

export class OAuth {
  file: string;
  codes: Map<string, Code>;
  pending: Map<string, Pending>;
  db: Db;

  constructor(file: string) {
    this.file = file;
    this.codes = new Map();   // code -> {client_id, redirect_uri, challenge, email, exp}
    this.pending = new Map(); // consent id -> {client_id, redirect_uri, challenge, state, exp}
    let db: Partial<Db>;
    try { db = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Db>; } catch { db = {}; }
    this.db = Object.assign(db, { clients: db.clients || {}, tokens: db.tokens || [] }); // fills what is missing, in place
  }

  save(): void {
    const now = Date.now();
    this.db.tokens = this.db.tokens.filter(t => t.exp > now);
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.db, null, 2), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }

  metadata(base: string) {
    return {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['dodo'],
    };
  }

  // Dynamic client registration (RFC 7591), public clients.
  register(body: RegisterRequest) {
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
    if (!uris.length || uris.length > 10) throw oauthError('invalid_redirect_uri', 'redirect_uris is required');
    for (const u of uris) if (!okRedirect(u)) throw oauthError('invalid_redirect_uri', `not allowed: ${u} (https, or http on localhost)`);
    const name = String(body.client_name || 'MCP client').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 60) || 'MCP client';
    const id = 'c_' + crypto.randomBytes(12).toString('base64url');
    this.db.clients[id] = { name, redirect_uris: uris, created: new Date().toISOString().slice(0, 10) };
    this.save();
    return { client_id: id, client_name: name, redirect_uris: uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] };
  }

  // /authorize: check the request, remember it for the consent page. Errors that can't be sent
  // back to the client (bad client or redirect) are thrown with .direct.
  startAuthorize(q: AuthorizeQuery): { id: string; client: Client } {
    const client = this.client(q.client_id);
    if (!client || q.client_id == null) throw Object.assign(new Error('Unknown client: register again'), { direct: true as const }) satisfies DirectError;
    if (q.redirect_uri == null || !client.redirect_uris.includes(q.redirect_uri)) throw Object.assign(new Error('redirect_uri is not registered for this client'), { direct: true as const }) satisfies DirectError;
    if (q.response_type !== 'code') throw oauthError('unsupported_response_type', 'response_type must be code');
    if (!q.code_challenge || q.code_challenge_method !== 'S256') throw oauthError('invalid_request', 'PKCE with S256 is required');
    const id = random();
    this.pending.set(id, { client_id: q.client_id, redirect_uri: q.redirect_uri, challenge: q.code_challenge, state: q.state, exp: Date.now() + PENDING_TTL });
    return { id, client };
  }

  // The person's decision on the consent page -> the URL to send the browser to.
  finishAuthorize(id: string, email: string, allow: boolean): string {
    const p = this.pending.get(id);
    this.pending.delete(id);
    if (!p || p.exp < Date.now()) throw Object.assign(new Error('This sign-in request has expired: start again from the app'), { direct: true as const }) satisfies DirectError;
    const u = new URL(p.redirect_uri);
    if (p.state != null) u.searchParams.set('state', p.state);
    if (!allow) { u.searchParams.set('error', 'access_denied'); return u.toString(); }
    const code = random();
    this.codes.set(code, { client_id: p.client_id, redirect_uri: p.redirect_uri, challenge: p.challenge, email, exp: Date.now() + CODE_TTL });
    u.searchParams.set('code', code);
    return u.toString();
  }

  token(body: TokenRequest): TokenResponse {
    const client = this.client(body.client_id);
    if (!client) throw oauthError('invalid_client', 'unknown client_id');
    if (body.grant_type === 'authorization_code') {
      const c = this.codes.get(String(body.code || ''));
      this.codes.delete(String(body.code || ''));
      if (!c || c.exp < Date.now() || c.client_id !== body.client_id) throw oauthError('invalid_grant', 'bad or expired code');
      if (c.redirect_uri !== body.redirect_uri) throw oauthError('invalid_grant', 'redirect_uri does not match');
      if (!body.code_verifier || b64sha(String(body.code_verifier)) !== c.challenge) throw oauthError('invalid_grant', 'PKCE verification failed');
      return this.issue(c.client_id, c.email); // = body.client_id
    }
    if (body.grant_type === 'refresh_token') {
      const h = sha256(String(body.refresh_token || ''));
      const t = this.db.tokens.find(x => x.sha256 === h && x.kind === 'refresh');
      if (!t || t.exp < Date.now() || t.client_id !== body.client_id) throw oauthError('invalid_grant', 'bad or expired refresh token');
      this.db.tokens = this.db.tokens.filter(x => x !== t);
      return this.issue(t.client_id, t.email); // = body.client_id
    }
    throw oauthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
  }

  issue(client_id: string, email: string): TokenResponse {
    const access = random(), refresh = random(), now = Date.now();
    this.db.tokens.push(
      { sha256: sha256(access), kind: 'access', client_id, email, exp: now + ACCESS_TTL },
      { sha256: sha256(refresh), kind: 'refresh', client_id, email, exp: now + REFRESH_TTL },
    );
    this.save();
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope: 'dodo' };
  }

  // A bearer token -> {email, client} or null.
  // A registered client: own keys only, so ids like "constructor" are simply unknown.
  client(id: unknown): Client | undefined {
    return typeof id === 'string' && Object.hasOwn(this.db.clients, id) ? this.db.clients[id] : undefined;
  }

  verify(token: string): { email: string; client: string } | null {
    const h = sha256(token);
    const t = this.db.tokens.find(x => x.sha256 === h && x.kind === 'access');
    if (!t || t.exp < Date.now()) return null;
    const c = this.client(t.client_id);
    return c ? { email: t.email, client: c.name } : null;
  }

  sweep(): void {
    const now = Date.now();
    for (const m of [this.codes, this.pending]) for (const [k, v] of m) if (v.exp < now) m.delete(k);
  }
}

function okRedirect(u: string): boolean {
  let x: URL;
  try { x = new URL(u); } catch { return false; }
  if (x.hash) return false;
  if (x.protocol === 'https:') return true;
  return x.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname);
}

export function oauthError(error: string, description: string): OAuthError {
  return Object.assign(new Error(description), { oauth: error, status: error === 'invalid_client' ? 401 : 400 });
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s: unknown) => String(s).replace(/[&<>"']/g, c => ENTITIES[c]);

// The consent page: plain HTML, no scripts.
export function consentPage({ id, client, user, redirect }: { id: string; client: { name: string }; user: { name: string; email: string }; redirect: string }): string {
  const host = new URL(redirect).host;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect ${esc(client.name)} to dodo</title><link rel="icon" href="/icon.svg">
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:12vh auto;padding:0 1.25rem;color:#202020}
h1{font-size:1.3rem}ul{padding-left:1.2rem}.muted{color:#666;font-size:.9rem}.bar{display:flex;gap:.75rem;margin-top:1.5rem}
button{font:inherit;padding:.55rem 1.1rem;border-radius:8px;border:1px solid #ccc;background:#fff;cursor:pointer}
button.primary{background:#0f766e;border-color:#0f766e;color:#fff}
@media (prefers-color-scheme:dark){body{background:#1e1e1e;color:#eee}.muted{color:#aaa}button{background:#2a2a2a;color:#eee;border-color:#444}}</style></head>
<body><h1>Connect “${esc(client.name)}” to dodo?</h1>
<p>It will act as <b>${esc(user.name)}</b> (${esc(user.email)}) in your Spaces:</p>
<ul><li>read and change tasks and projects, with your role in each Space;</li><li>read requests to the secretary and answer them as the secretary.</li></ul>
<p class="muted">After you allow it, you go back to ${esc(host)}. Access lasts until you remove the client from dodo's OAuth file.</p>
<form method="post" action="/oauth/authorize"><input type="hidden" name="id" value="${esc(id)}">
<div class="bar"><button class="primary" name="decision" value="allow">Allow</button><button name="decision" value="deny">Deny</button></div></form>
</body></html>`;
}
