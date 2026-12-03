#!/usr/bin/env node
// Create dodo's bot as a GitHub App via the manifest flow (no form filling).
// Usage: node scripts/create-github-app.ts --name dodo-family [--url https://dodo.example.com] [--key ~/.config/dodo/github-app.pem] [--no-open]
// Opens GitHub in the browser; after you click "Create", the app's private key is saved to --key
// and the app id / install link are printed. Permissions: contents, issues and workflows (write),
// metadata (read). Workflows: Space repos carry .github/workflows/, and GitHub rejects pushes that
// touch them without it.
// The app is "public" only so that other people can install it on their own repos; installing
// always needs the repo owner's consent.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

const args = process.argv.slice(2);
// a missing default makes the result `string | undefined`
const opt = <D extends string | undefined = undefined>(k: string, d?: D): string | D => { const i = args.indexOf('--' + k); return (i >= 0 ? args[i + 1] : undefined) ?? (d as D); };
const name = opt('name');
if (!name) { console.error('Usage: node scripts/create-github-app.ts --name <app-name> [--url <homepage>] [--key <pem path>]'); process.exit(1); }
const keyPath = opt('key', '~/.config/dodo/github-app.pem').replace(/^~(?=\/)/, os.homedir());
const PORT = 8790;

const manifest = {
  name,
  url: opt('url', 'https://github.com'),
  description: 'dodo secretary bot: edits task files and handles issues in dodo Space repos.',
  public: true,
  redirect_url: `http://127.0.0.1:${PORT}/callback`,
  default_permissions: { contents: 'write', issues: 'write', workflows: 'write', metadata: 'read' },
  default_events: [],
  hook_attributes: { url: opt('url', 'https://github.com'), active: false },
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  if (url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(`<!doctype html><body style="font:16px system-ui;margin:40px">
      <form method="post" action="https://github.com/settings/apps/new">
      <input type="hidden" name="manifest" value="${esc(JSON.stringify(manifest))}">
      <p>Creating the GitHub App <b>${esc(name)}</b> on your account.</p><button>Continue on GitHub</button></form>
      <script>document.forms[0].submit()</script></body>`);
  }
  if (url.pathname === '/callback') {
    const code = url.searchParams.get('code');
    const r = await fetch(`https://api.github.com/app-manifests/${code}/conversions`, { method: 'POST', headers: { accept: 'application/vnd.github+json' } });
    const app = await r.json() as { message?: string; pem: string; slug: string; name: string; id: number };
    if (!r.ok) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('GitHub: ' + (app.message || r.status));
      console.error('Conversion failed:', app.message || r.status);
      process.exit(1);
    }
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    fs.writeFileSync(keyPath, app.pem, { mode: 0o600 });
    const install = `https://github.com/apps/${app.slug}/installations/new`;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><body style="font:16px system-ui;margin:40px"><p>Created <b>${esc(app.name)}</b> (id ${app.id}).</p>
      <p>Next: <a href="${install}">install it</a> on your dodo Space repos only ("Only select repositories").</p></body>`);
    console.log(`\nCreated GitHub App "${app.name}" (id ${app.id}, slug ${app.slug}).`);
    console.log(`Private key saved to ${keyPath}`);
    console.log(`Add to data/config.json: "github": {"appId": ${app.id}, "privateKeyPath": "${keyPath}"}`);
    console.log(`Install (each person, on their own repos): ${install}`);
    setTimeout(() => process.exit(0), 300);
    return;
  }
  res.writeHead(404); res.end();
});

server.listen(PORT, '127.0.0.1', () => {
  const start = `http://127.0.0.1:${PORT}/`;
  console.log(`Opening ${start} … (if nothing opens, visit it in your browser)`);
  if (!args.includes('--no-open')) execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [start], () => {});
});
