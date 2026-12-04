// The web app's files from public/: the UI bundle (built on start), index.html with versioned
// asset URLs and a Content Security Policy, the host's custom.css.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ROOT } from '../config.ts';
import { buildUi } from '../../scripts/build-ui.ts';
import type { App } from '../types.ts';

const PUBLIC = path.join(ROOT, 'public');

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.map': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

// "private": proxies (Cloudflare) must not cache or rewrite it; browsers revalidate every time,
// so an update reaches everyone on the next load.
const NO_CACHE = 'private, no-cache';

// The UI is bundled by esbuild (scripts/build-ui.ts) into public/dist/app.js, here on start; in dev
// mode it is rebuilt on every change. A failed build keeps the last good bundle.
export async function buildUiOnStart(app: App): Promise<void> {
  const devMode = app.config.auth?.mode === 'dev';
  await buildUi({ watch: devMode }).catch(e => console.error('UI build failed:', (e as Error).message));
}

// index.html with ?v=<mtime> on the bundle and app.css, so a browser (or proxy) holding old
// copies loads the new code after an update.
async function versionedIndex(): Promise<string> {
  const v = async (rel: string): Promise<string> => Math.floor((await fs.stat(path.join(PUBLIC, rel))).mtimeMs).toString(36);
  const html = await fs.readFile(path.join(PUBLIC, 'index.html'), 'utf8');
  return html
    .replace('href="app.css"', `href="/app.css?v=${await v('app.css')}"`)
    .replace('<script type="module" src="dist/app.js"></script>', `<script type="module" src="/dist/app.js?v=${await v('dist/app.js')}"></script>`);
}

// Content Security Policy: only our own scripts (the inline one by hash), no external
// requests of any kind, so hostile task text cannot load or leak anything.
function csp(html: string): string {
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(m => `'sha256-${crypto.createHash('sha256').update(m[1]!).digest('base64')}'`);
  return [
    "default-src 'self'", `script-src 'self' ${hashes.join(' ')}`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
    "connect-src 'self'", "font-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; ');
}

export async function serveStatic(app: App, req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
  if (pathname === '/custom.css') { // the host's own style overrides, next to the config (not in Space repos)
    const css = await fs.readFile(path.join(path.dirname(app.configPath), 'custom.css'), 'utf8').catch(() => '');
    res.writeHead(200, { 'content-type': TYPES['.css'], 'cache-control': NO_CACHE });
    res.end(css);
    return;
  }
  let file = path.normalize(path.join(PUBLIC, decodeURIComponent(pathname)));
  if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); res.end(); return; }
  let stat;
  try {
    stat = await fs.stat(file);
    if (stat.isDirectory()) { file = path.join(file, 'index.html'); stat = await fs.stat(file); }
  } catch {
    file = path.join(PUBLIC, 'index.html'); // SPA fallback
    stat = await fs.stat(file);
  }
  if (file === path.join(PUBLIC, 'index.html')) { // versioned asset URLs: never run stale cached code
    const html = await versionedIndex();
    res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': NO_CACHE, 'content-security-policy': csp(html) });
    res.end(html);
    return;
  }
  const modified = new Date(Math.floor(stat.mtimeMs / 1000) * 1000);
  const headers = { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': NO_CACHE, 'last-modified': modified.toUTCString() };
  const since = Date.parse(req.headers['if-modified-since'] || '');
  if (since >= modified.getTime()) { res.writeHead(304, headers); res.end(); return; }
  res.writeHead(200, headers);
  res.end(await fs.readFile(file));
}
