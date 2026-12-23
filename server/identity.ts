// Who is asking and what they may see: API tokens, OAuth tokens (the remote MCP), Cloudflare
// Access (or dev mode) for people in the browser; then the member and their Spaces.
// userFor is the one place where everyone's things become one person's: see User in types.ts.
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { verifyAccessJwt } from './auth.ts';
import { authMode } from './config.ts';
import { syncCalendars } from './calendar.ts';
import { fail } from './errors.ts';
import { githubConfigured } from './github.ts';
import { OwnReminders } from './reminders.ts';
import type { Space } from './store.ts';
import type { App, Config, User, Who } from './types.ts';

// API tokens for local tools (the MCP server, scripts): config.apiTokens = [{name, email, sha256}].
// Only hashes are stored; scripts/create-token.ts makes one.
const sha256 = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
export const tokenTable = (config: Config): Map<string, Who> =>
  new Map((config.apiTokens || []).map(t => [t.sha256, { email: t.email, client: t.client || t.name || null }]));

/** The token of an `Authorization: Bearer` header, or null when the request has none. */
function bearerToken(req: IncomingMessage): string | null {
  const auth = req.headers.authorization || '';
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
}

/** Who a bearer token belongs to: an API token from the config, or an OAuth access token. */
export function tokenOwner(app: App, req: IncomingMessage): Who | null {
  const token = bearerToken(req);
  return token == null ? null : app.apiTokens.get(sha256(token)) || app.oauth.verify(token) || null;
}

// Cloudflare mode: the Access JWT must verify (team domain + application AUD from config);
// requests without a valid token are rejected even if they carry an email header.
// Returns {email, client}: client names the agent behind a token (null for a person in the browser).
export async function authenticate(app: App, req: IncomingMessage): Promise<Who | null> {
  return bearerToken(req) != null ? tokenOwner(app, req) : browserUser(app, req);
}

// A person in the browser (Cloudflare Access, or dev mode). Never a token.
export async function browserUser(app: App, req: IncomingMessage): Promise<Who | null> {
  const { config } = app;
  const mode = authMode(config);
  if (mode === 'cloudflare') {
    const header = req.headers['cf-access-jwt-assertion'];
    const token = (Array.isArray(header) ? header[0] : header) || /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(req.headers.cookie || '')?.[1];
    try { const email = await verifyAccessJwt(token, config.auth ?? {}); return email ? { email, client: null } : null; } catch (e) { console.error('Access verification failed:', (e as Error).message); return null; }
  }
  if (mode === 'dev') return config.auth?.devEmail ? { email: config.auth.devEmail, client: null } : null;
  return null;
}

/** The member behind a sign-in, with the Spaces they see; null when they see none. */
export function userFor(app: App, who: Who | null | undefined): User | null {
  if (!who?.email) return null;
  const { email, client } = who;
  const visible = app.spaces.flatMap(s => { const role = s.roleOf(email); return role ? [{ s, role }] : []; });
  if (!visible.length) return null;
  const member = visible[0]!.s.data.space.members.find(m => m.email.toLowerCase() === email.toLowerCase());
  const ids = new Set(visible.map(v => v.s.id));
  return {
    email, name: member?.name || email, client: client || null, visible,
    assistant: app.assistants.of(email), google: app.google.of(email), reminders: new OwnReminders(app.reminders, email, visible.map(v => v.s)),
    calendars: (app.config.calendars || []).filter(c => ids.has(c.space)).map(({ url: _, ...c }) => c),
    syncCalendars: spaceIds => syncCalendars(app, spaceIds.filter(id => ids.has(id))),
    server: { publicUrl: (app.config.publicUrl || '').replace(/\/+$/, ''), auth: authMode(app.config), github: githubConfigured() },
  };
}

/** A Space the user sees (404 otherwise); with write, one they may change (403 for a viewer). */
export function access(user: User, spaceId: unknown, write = false): Space {
  const v = user.visible.find(x => x.s.id === spaceId) || fail(404, `No such space: ${spaceId}`);
  if (write && v.role === 'viewer') fail(403, 'Read-only access to this space');
  return v.s;
}

/** The user's Spaces, or only the one named by `?space=` when a request names one. */
export const inScope = (user: User, space: string | undefined): User['visible'] =>
  user.visible.filter(v => !space || v.s.id === space);
