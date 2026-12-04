// Reading requests and writing JSON answers: bodies (JSON or forms, 2 MB at most), same-origin
// checks, and the public base URL of a request.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fail } from '../errors.ts';
import type { Body, Config } from '../types.ts';

/** A JSON answer that nothing caches. */
export function sendJson(res: ServerResponse, status: number, obj: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(obj));
}

export async function readText(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) { size += c.length; if (size > 2 << 20) fail(413, 'Body too large'); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}
export async function readBody(req: IncomingMessage): Promise<Body> {
  const text = await readText(req);
  if (!text) return {};
  let v: unknown;
  try { v = JSON.parse(text); } catch { fail(400, 'Invalid JSON'); }
  // Unchecked: routes read the fields they need off it (an array or scalar has none of them).
  return v as Body;
}
export async function readForm(req: IncomingMessage): Promise<Record<string, unknown>> {
  const text = await readText(req);
  return /^application\/json\b/i.test(req.headers['content-type'] || '') ? JSON.parse(text || '{}') as Record<string, unknown> : Object.fromEntries(new URLSearchParams(text));
}

// The public base URL of this request: publicUrl when it is that host, else what the request says.
export function baseUrl(config: Config, req: IncomingMessage): string {
  const pub = (config.publicUrl || '').replace(/\/+$/, '');
  if (pub && new URL(pub).host === req.headers.host) return pub;
  return `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host}`;
}
// Form posts from a page with no-referrer carry "Origin: null": then trust Sec-Fetch-Site, which the browser sets.
export const sameOrigin = (req: IncomingMessage): boolean => {
  const o = req.headers.origin, site = req.headers['sec-fetch-site'];
  if (!o) return !site || site === 'same-origin' || site === 'none';
  if (o === 'null') return site === 'same-origin';
  try { return new URL(o).host === req.headers.host; } catch { return false; }
};
