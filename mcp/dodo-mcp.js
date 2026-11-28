#!/usr/bin/env node
// dodo MCP server over stdio (no dependencies), for Claude Code, Cowork and other MCP clients.
// It talks to a running dodo server over its API, so every change goes through the same checks,
// commits and sync as the web app. The tools themselves are in tools.js.
// Config: DODO_URL (default http://127.0.0.1:8787), DODO_TOKEN or DODO_TOKEN_FILE
// (default ~/.config/dodo/token, made by scripts/create-token.js).
import fs from 'node:fs';
import { createMcp } from './tools.js';

const BASE = (process.env.DODO_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const TOKEN_FILE = (process.env.DODO_TOKEN_FILE || '~/.config/dodo/token').replace(/^~(?=\/)/, process.env.HOME);
const token = () => process.env.DODO_TOKEN || fs.readFileSync(TOKEN_FILE, 'utf8').trim();

async function api(method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { authorization: `Bearer ${token()}`, ...(method === 'GET' ? {} : { 'content-type': 'application/json' }) },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401 || (res.status === 403 && !json.error)) throw new Error('dodo refused the token: check DODO_TOKEN / the token file and that the server was restarted after create-token');
  if (!res.ok) throw new Error(json.error || `${res.status} ${res.statusText}`);
  return json;
}

const handle = createMcp({ api });
const send = msg => msg && process.stdout.write(JSON.stringify(msg) + '\n');

let buf = '';
const pending = new Set();
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    const p = handle(msg).then(send).finally(() => pending.delete(p));
    pending.add(p);
  }
});
process.stdin.on('end', () => Promise.allSettled([...pending]).then(() => process.exit(0)));
