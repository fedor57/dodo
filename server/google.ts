// Google accounts, connected with OAuth 2.0 (web server flow): to read calendars, and for a
// person's reminders through Google Tasks (server/reminders.ts). The client
// (a Google Cloud OAuth client of type "Web application") is the JSON file Google lets you
// download, named in data/config.json `google.clientFile`; refresh tokens are kept in
// google-tokens.json next to the config (git-ignored, mode 600). Neither is ever logged.
// Each account remembers the dodo member who connected it (`owner`): their reminders go to it.
// Calendars are read only (calendar.readonly); Google Tasks asks for the tasks scope, added to the
// scopes the account already granted.
import fs from 'node:fs/promises';
import crypto from 'node:crypto';

export const READ_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/calendar.readonly'];
export const TASKS_SCOPE = 'https://www.googleapis.com/auth/tasks';
export const TASKS_SCOPES = ['openid', 'email', TASKS_SCOPE];
const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
export const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';

interface Client { client_id: string; client_secret: string }
interface Account { refresh_token: string; scope: string; connected: string; owner?: string }
/** A connected account as the rest of the server sees it (no token). */
export interface AccountInfo { email: string; scope: string; connected: string; owner: string | null }
interface Stored { accounts: Record<string, Account> }

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

export class Google {
  tokensFile: string;
  clientFile: string | null;
  private pending = new Map<string, { email: string; redirect: string; tasks: boolean; at: number }>();
  private access = new Map<string, { token: string; until: number }>();

  constructor(tokensFile: string, clientFile: string | null) {
    this.tokensFile = tokensFile;
    this.clientFile = clientFile ? clientFile.replace(/^~(?=\/)/, process.env.HOME || '~') : null;
  }

  configured(): boolean { return !!this.clientFile; }

  private async client(): Promise<Client> {
    if (!this.clientFile) throw new Error('Google is not set up: add google.clientFile to the config');
    const j: unknown = JSON.parse(await fs.readFile(this.clientFile, 'utf8'));
    const c = isObj(j) ? (isObj(j.web) ? j.web : isObj(j.installed) ? j.installed : j) : {};
    if (typeof c.client_id !== 'string' || typeof c.client_secret !== 'string') throw new Error('the Google client file has no client_id / client_secret');
    return { client_id: c.client_id, client_secret: c.client_secret };
  }

  private async load(): Promise<Stored> {
    try {
      const j: unknown = JSON.parse(await fs.readFile(this.tokensFile, 'utf8'));
      return isObj(j) && isObj(j.accounts) ? { accounts: j.accounts as Record<string, Account> } : { accounts: {} };
    } catch { return { accounts: {} }; }
  }

  private async save(s: Stored): Promise<void> {
    await fs.writeFile(this.tokensFile, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
  }

  async accounts(): Promise<AccountInfo[]> {
    return Object.entries((await this.load()).accounts).map(([email, a]) => ({ email, scope: a.scope, connected: a.connected, owner: a.owner ?? null }));
  }

  /** One member's side of it: only the accounts they connected themselves. */
  of(member: string): OwnGoogle { return new OwnGoogle(this, member); }

  /** The Google account a dodo member gets reminders on: one they connected with the Tasks scope
   * (an account connected before owners were kept counts for the member with its email). */
  async tasksAccount(member: string): Promise<string | null> {
    const m = member.toLowerCase();
    const list = (await this.accounts()).filter(a => a.scope.split(' ').includes(TASKS_SCOPE));
    return (list.find(a => a.owner === m) ?? list.find(a => !a.owner && a.email === m))?.email ?? null;
  }

  /** The consent page to send a person to. `redirect`: this server's /google/callback. */
  async authUrl(redirect: string, email: string, scopes = READ_SCOPES): Promise<string> {
    const now = Date.now();
    for (const [k, p] of this.pending) if (now - p.at > 600000) this.pending.delete(k);
    const state = crypto.randomBytes(18).toString('base64url');
    this.pending.set(state, { email, redirect, tasks: scopes.includes(TASKS_SCOPE), at: now });
    const q = new URLSearchParams({
      client_id: (await this.client()).client_id, redirect_uri: redirect, response_type: 'code', scope: scopes.join(' '),
      access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state,
    });
    return `${AUTH}?${q}`;
  }

  /** The callback: exchange the code, keep the refresh token. Returns the Google account's
   * email, and whether this was for Google Tasks (else calendars). */
  async finish(code: string, state: string, email: string): Promise<{ account: string; tasks: boolean }> {
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p || p.email !== email || Date.now() - p.at > 600000) throw new Error('This sign-in link expired or was not started here: start again.');
    const c = await this.client();
    const res = await fetch(TOKEN, { method: 'POST', body: new URLSearchParams({ code, client_id: c.client_id, client_secret: c.client_secret, redirect_uri: p.redirect, grant_type: 'authorization_code' }), signal: AbortSignal.timeout(20000) });
    const j: unknown = await res.json().catch(() => null);
    if (!res.ok || !isObj(j) || typeof j.access_token !== 'string') throw new Error(`Google refused the sign-in (HTTP ${res.status})`);
    // the id token came straight from Google over TLS: its payload names the account
    const idPayload = typeof j.id_token === 'string' ? JSON.parse(Buffer.from(j.id_token.split('.')[1] || '', 'base64url').toString('utf8')) as unknown : null;
    const account = isObj(idPayload) && typeof idPayload.email === 'string' ? idPayload.email.toLowerCase() : null;
    if (!account) throw new Error('Google did not say which account this is');
    const s = await this.load();
    const refresh = typeof j.refresh_token === 'string' ? j.refresh_token : s.accounts[account]?.refresh_token;
    if (!refresh) throw new Error('Google sent no refresh token: remove dodo from the account\'s third-party access and connect again');
    s.accounts[account] = { refresh_token: refresh, scope: typeof j.scope === 'string' ? j.scope : '', connected: new Date().toISOString(), owner: email.toLowerCase() };
    await this.save(s);
    this.access.set(account, { token: j.access_token, until: Date.now() + (Number(j.expires_in) || 3000) * 1000 - 60000 });
    return { account, tasks: p.tasks };
  }

  /** Forget an account: its refresh token is dropped here (the person can also remove dodo from
   * the account's third-party access in Google). */
  async disconnect(account: string): Promise<void> {
    const s = await this.load();
    delete s.accounts[account];
    await this.save(s);
    this.access.delete(account);
  }

  /** An access token for the account (refreshed when it is about to expire). */
  async token(account: string): Promise<string> {
    const a = this.access.get(account);
    if (a && a.until > Date.now()) return a.token;
    const stored = (await this.load()).accounts[account];
    if (!stored) throw new Error(`Google account ${account} is not connected`);
    const c = await this.client();
    const res = await fetch(TOKEN, { method: 'POST', body: new URLSearchParams({ refresh_token: stored.refresh_token, client_id: c.client_id, client_secret: c.client_secret, grant_type: 'refresh_token' }), signal: AbortSignal.timeout(20000) });
    const j: unknown = await res.json().catch(() => null);
    if (!res.ok || !isObj(j) || typeof j.access_token !== 'string') throw new Error(`Google account ${account}: the connection no longer works (HTTP ${res.status}); connect it again`);
    this.access.set(account, { token: j.access_token, until: Date.now() + (Number(j.expires_in) || 3000) * 1000 - 60000 });
    return j.access_token;
  }

  /** GET a Google API URL as the account; JSON. */
  async get(account: string, url: string): Promise<unknown> {
    const res = await fetch(url, { headers: { authorization: `Bearer ${await this.token(account)}` }, signal: AbortSignal.timeout(30000) });
    const j: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = isObj(j) && isObj(j.error) && typeof j.error.message === 'string' ? j.error.message : `HTTP ${res.status}`;
      throw new Error(`Google: ${msg}`);
    }
    return j;
  }

  /** The calendars an account sees: id, name, its access. */
  async calendars(account: string): Promise<{ id: string; summary: string; accessRole: string; primary: boolean }[]> {
    const j = await this.get(account, `${CALENDAR_API}/users/me/calendarList?maxResults=250`);
    const items = isObj(j) && Array.isArray(j.items) ? j.items : [];
    return items.filter(isObj).map(c => ({ id: String(c.id ?? ''), summary: String(c.summaryOverride ?? c.summary ?? ''), accessRole: String(c.accessRole ?? ''), primary: c.primary === true }));
  }
}

/** Google as one dodo member uses it: their own accounts, never anyone else's. */
export class OwnGoogle {
  #google: Google;
  #member: string;
  constructor(google: Google, member: string) { this.#google = google; this.#member = member.toLowerCase(); }

  configured(): boolean { return this.#google.configured(); }
  /** The account their reminders go to. */
  tasksAccount(): Promise<string | null> { return this.#google.tasksAccount(this.#member); }
  /** The accounts they connected (one from before owners were kept: the account with their email). */
  async accounts(): Promise<string[]> {
    return (await this.#google.accounts()).filter(a => (a.owner ?? a.email) === this.#member).map(a => a.email);
  }
  async calendars(account: string): ReturnType<Google['calendars']> {
    if (!(await this.accounts()).includes(account)) throw new Error('No such account');
    return this.#google.calendars(account);
  }
  /** Sign in to one more account: the address to go to, then the callback's code and state. */
  authUrl(redirect: string, scopes?: string[]): Promise<string> { return this.#google.authUrl(redirect, this.#member, scopes); }
  finish(code: string, state: string): ReturnType<Google['finish']> { return this.#google.finish(code, state, this.#member); }
}
