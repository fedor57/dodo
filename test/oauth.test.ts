// Remote MCP over HTTP with OAuth: register, consent, PKCE, tokens, refresh, then tool calls that
// commit as the person with the client's name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { initSpace, commitAll } from '../scripts/init-space.ts';

async function startServer() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dodo-oauth-'));
  const sp = path.join(tmp, 'space');
  initSpace(sp, { name: 'T', owner: 'o@x.y' });
  commitAll(sp, 'init');
  const port = 20000 + Math.floor(Math.random() * 20000);
  const apiTokens = [{ name: 'test', client: 'Tester', email: 'o@x.y', sha256: crypto.createHash('sha256').update('secret-token').digest('hex') }];
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ port, host: '127.0.0.1', auth: { mode: 'dev', devEmail: 'o@x.y' }, apiTokens, spaces: [{ id: 't', path: 'space' }] }));
  const p = spawn(process.execPath, ['server/server.ts', path.join(tmp, 'config.json')], { env: { ...process.env, GITHUB_TOKEN: '', GITHUB_APP_ID: '' } });
  await new Promise<void>((ok, bad) => {
    let out = '';
    p.stdout.on('data', (c: Buffer) => { out += c; if (out.includes('dodo on')) ok(); });
    p.stderr.on('data', (c: Buffer) => { out += c; });
    p.on('exit', () => bad(new Error(out)));
  });
  return { tmp, sp, base: `http://127.0.0.1:${port}`, stop: () => p.kill() };
}

test('oauth: register, consent, PKCE, MCP over HTTP, refresh rotation', async () => {
  const { sp, base, stop } = await startServer();
  try {
    const post = (url: string, body: string | object, headers: Record<string, string> = {}) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

    // Unauthenticated MCP points at the metadata.
    const r0 = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(r0.status, 401);
    assert.match(r0.headers.get('www-authenticate')!, /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource"/);
    const prm = await (await fetch(base + '/.well-known/oauth-protected-resource')).json();
    const asm = await (await fetch(prm.authorization_servers[0] + '/.well-known/oauth-authorization-server')).json();
    assert.equal(asm.code_challenge_methods_supported[0], 'S256');

    // Register; only https or localhost redirects.
    assert.equal((await post('/oauth/register', { redirect_uris: ['http://evil.example/cb'] })).status, 400);
    const client = await (await post('/oauth/register', { client_name: 'Test Agent', redirect_uris: ['http://127.0.0.1:9/cb'] })).json();

    // Authorize -> consent page -> allow -> code.
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const q = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: 'http://127.0.0.1:9/cb', code_challenge: challenge, code_challenge_method: 'S256', state: 'st' });
    const page = await (await fetch(`${base}/oauth/authorize?${q}`)).text();
    assert.match(page, /Connect “Test Agent” to dodo/);
    const id = /name="id" value="([^"]+)"/.exec(page)![1];
    const cross = await post('/oauth/authorize', `id=${id}&decision=allow`, { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://evil.example' });
    assert.equal(cross.status, 400);
    // A form post from a no-referrer page: Origin is "null", Sec-Fetch-Site decides.
    const nul = await post('/oauth/authorize', `id=${id}&decision=allow`, { 'content-type': 'application/x-www-form-urlencoded', origin: 'null', 'sec-fetch-site': 'cross-site' });
    assert.equal(nul.status, 400);
    const pageN = await (await fetch(`${base}/oauth/authorize?${q}`)).text();
    const okN = await post('/oauth/authorize', `id=${/name="id" value="([^"]+)"/.exec(pageN)![1]}&decision=allow`, { 'content-type': 'application/x-www-form-urlencoded', origin: 'null', 'sec-fetch-site': 'same-origin' });
    assert.equal(okN.status, 302);
    const page2 = await (await fetch(`${base}/oauth/authorize?${q}`)).text();
    const id2 = /name="id" value="([^"]+)"/.exec(page2)![1];
    const back = await post('/oauth/authorize', `id=${id2}&decision=allow`, { 'content-type': 'application/x-www-form-urlencoded', origin: base });
    assert.equal(back.status, 302);
    const loc = new URL(back.headers.get('location')!);
    assert.equal(loc.searchParams.get('state'), 'st');
    const code = loc.searchParams.get('code')!;

    // Token: PKCE must match; codes are single-use.
    const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
    const FORM: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
    const bad = await post('/oauth/token', form({ grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: 'http://127.0.0.1:9/cb', code_verifier: 'wrong' }), FORM);
    assert.equal((await bad.json()).error, 'invalid_grant');
    // the failed attempt burned the code: get a new one
    const page3 = await (await fetch(`${base}/oauth/authorize?${q}`)).text();
    const back3 = await post('/oauth/authorize', `id=${/name="id" value="([^"]+)"/.exec(page3)![1]}&decision=allow`, { 'content-type': 'application/x-www-form-urlencoded', origin: base });
    const code3 = new URL(back3.headers.get('location')!).searchParams.get('code')!;
    const tok = await (await post('/oauth/token', form({ grant_type: 'authorization_code', code: code3, client_id: client.client_id, redirect_uri: 'http://127.0.0.1:9/cb', code_verifier: verifier }), FORM)).json();
    assert.ok(tok.access_token && tok.refresh_token);

    // MCP over HTTP with the token.
    const rpc = async (token: string, m: object) => (await post('/mcp', { jsonrpc: '2.0', id: 1, ...m }, { authorization: `Bearer ${token}` })).json();
    const init = await rpc(tok.access_token, { method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    assert.equal(init.result.serverInfo.name, 'dodo');
    const made = await rpc(tok.access_token, { method: 'tools/call', params: { name: 'dodo_create_task', arguments: { space: 't', title: 'Buy milk', request: 7 } } });
    assert.equal(JSON.parse(made.result.content[0].text).id, 'inbox/buy-milk');
    const msg = execFileSync('git', ['log', '-1', '--format=%B'], { cwd: sp, encoding: 'utf8' });
    assert.match(msg, /Refs #7\nVia: Test Agent/);
    const guide = await rpc(tok.access_token, { method: 'tools/call', params: { name: 'dodo_guide', arguments: { topic: 'secretary' } } });
    assert.match(guide.result.content[0].text, /# The dodo secretary/);

    // Refresh rotates: the old refresh token stops working.
    const tok2 = await (await post('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: client.client_id }), FORM)).json();
    assert.ok(tok2.access_token);
    const again = await post('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: client.client_id }), FORM);
    assert.equal((await again.json()).error, 'invalid_grant');
    assert.equal((await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: 'Bearer nope' })).status, 401);
    // a hosted client may send its own Origin: the token is what counts
    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
    assert.equal((await post('/mcp', ping, { authorization: `Bearer ${tok2.access_token}`, origin: 'https://client.example' })).status, 200);
    const noToken = await post('/mcp', ping, { origin: 'https://client.example' });
    assert.equal(noToken.status, 401);
    assert.match(noToken.headers.get('www-authenticate') ?? '', /resource_metadata=/);
  } finally { stop(); }
});

test('mcp over http: dodo_apply is one commit, all or nothing, with $references and dry runs', async () => {
  const { sp, base, stop } = await startServer();
  try {
    const call = async (name: string, args: object) => {
      const r = await (await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer secret-token' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json();
      return { error: r.result.isError, out: r.result.isError ? r.result.content[0].text : JSON.parse(r.result.content[0].text) };
    };
    const commits = () => Number(execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: sp, encoding: 'utf8' }));
    const before = commits();
    const state = async (since?: string) => (await fetch(`${base}/api/state${since ? `?since=${encodeURIComponent(since)}` : ''}`)).json();
    const s0 = await state();
    assert.ok(s0.tag && s0.spaces.length === 1);
    assert.deepEqual(await state(s0.tag), { unchanged: true, tag: s0.tag });
    const ops = [
      { op: 'create', as: 'trip', title: 'Plan the trip', due: '2026-12-01' },
      { op: 'create', title: 'Book flights', parent: '$trip', priority: 'p1' },
      { op: 'comment', id: '$trip', text: 'From the request' },
    ];
    const dry = await call('dodo_apply', { space: 't', operations: ops, dry_run: true });
    assert.equal(dry.out.dry_run, true);
    assert.equal(commits(), before);
    assert.equal(fs.existsSync(path.join(sp, 'inbox/plan-the-trip.yaml')), false);

    const bad = await call('dodo_apply', { space: 't', operations: [...ops, { op: 'update', id: 'inbox/nope', title: 'x' }] });
    assert.equal(bad.error, true);
    assert.match(bad.out, /operation 4 \(update\)/);
    assert.equal(commits(), before);
    assert.equal(fs.existsSync(path.join(sp, 'inbox/plan-the-trip.yaml')), false);

    const ok = await call('dodo_apply', { space: 't', message: 'Plan the trip', request: 3, operations: ops });
    assert.deepEqual(ok.out.results.map((r: { id: string }) => r.id), ['inbox/plan-the-trip', 'inbox/plan-the-trip/book-flights', 'inbox/plan-the-trip']);
    assert.equal(commits(), before + 1);
    const s1 = await state(s0.tag);
    assert.ok(s1.spaces && s1.tag !== s0.tag, 'a change gives a new tag and the full state');
    assert.match(execFileSync('git', ['log', '-1', '--format=%B'], { cwd: sp, encoding: 'utf8' }), /^Plan the trip\n\nRefs #3\nVia: Tester/);
    const t = await call('dodo_get_task', { space: 't', id: 'inbox/plan-the-trip' });
    assert.equal(t.out.subtasks[0].title, 'Book flights');
    assert.equal(t.out.comments.length, 1);
  } finally { stop(); }
});
