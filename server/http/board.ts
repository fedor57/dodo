// The wall board over HTTP (server/board.md; setup: deploy/board.md). Not behind the browser sign-in: a device token
// opens it (config.boards; only its SHA-256 is kept). The token comes once in the URL
// (/board?token=…), is kept in a cookie for /board only, and can read the board and mark its
// entries done, nothing else:
//   GET  /board                 the family day (the night screen in the quiet hours)
//   ?auto=1 on any page         an automatic load (refresh, idle): does not wake the board at night
//   GET  /board/week?person=e   a person's week (no person: everyone's)
//   POST /board/done            key=<entry key>: done / undo one of today's entries
//   POST /board/dismiss         space, id, date: a message is no longer relevant (that day)
//   POST /board/touch           any touch (at most every 30 s): emits boardTouch (server/events.ts)
//   GET  /board/sw.js           the service worker: the last good page when the server cannot answer
//   GET  /board/beep.wav        the alert beep (no token: Fully Kiosk's player sends no cookie)
//   GET  /board/tag?u=<page>    the tag of what that page would show now (polled; not a tap)
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import * as engine from '../engine.ts';
import { applyPlanOps, nowStamp } from '../plans.ts';
import { dismissMessage } from '../messages.ts';
import { BOARD_HEADER, BOARD_SW, TAG_MARK, WAKE_MS, boardDay, boardCsp, boardSpaces, findEntry, isNight, nightState, renderFamily, renderNight, renderWeek } from '../board.ts';
import { readForm, sameOrigin } from './io.ts';
import { short } from '../api/input.ts';
import type { Actor, App, BoardConfig } from '../types.ts';

const COOKIE = 'dodo_board';
/** Board name -> until when a tap keeps it awake at night (ms); kept in memory only. */
const awake = new Map<string, number>();
const sha256 = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');

function boardOf(app: App, token: string | null | undefined): BoardConfig | null {
  if (!token) return null;
  const h = Buffer.from(sha256(token), 'hex');
  return (app.config.boards || []).find(b => /^[0-9a-f]{64}$/.test(b.sha256) && crypto.timingSafeEqual(Buffer.from(b.sha256, 'hex'), h)) ?? null;
}
const cookieToken = (req: IncomingMessage): string | null => new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie || '')?.[1] ?? null;

function send(res: ServerResponse, status: number, html: string, csp = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", extra: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': csp, ...extra });
  res.end(html);
}
const redirect = (res: ServerResponse, to: string, headers: Record<string, string> = {}): void => {
  res.writeHead(303, { location: to, 'cache-control': 'no-store', ...headers });
  res.end();
};
/** Where to go back to after a post: a board page only. */
const backTo = (v: unknown): string => (typeof v === 'string' && /^\/board(\/week)?(\?[\w%.@=&+-]*)?$/.test(v) ? v : '/board');

/** The alert beep, like a microwave that has finished: three short 2 kHz beeps, a soft edge on
 * each so the small speaker does not click. 16-bit mono WAV, made once. */
let beepWav: Buffer | null = null;
function beep(): Buffer {
  if (beepWav) return beepWav;
  const rate = 22050, on = 0.32, off = 0.18, n = Math.round(rate * (3 * on + 2 * off));
  const pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate, k = t % (on + off);
    if (k >= on) continue;
    const edge = Math.min(1, k / 0.01, (on - k) / 0.01);
    const v = (Math.sin(2 * Math.PI * 2000 * t) + Math.sin(2 * Math.PI * 6000 * t) / 3) * 0.6 * edge;
    pcm.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return (beepWav = Buffer.concat([h, pcm]));
}

export async function serveBoard(app: App, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (url.pathname === '/board/sw.js' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'service-worker-allowed': '/board' });
    res.end(BOARD_SW);
    return;
  }
  if (url.pathname === '/board/beep.wav' && (req.method === 'GET' || req.method === 'HEAD')) {
    res.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'public, max-age=86400' });
    res.end(req.method === 'GET' ? beep() : undefined);
    return;
  }
  // The token in the URL: keep it in a cookie and drop it from the address.
  const fromUrl = url.searchParams.get('token');
  if (fromUrl !== null) {
    const b = boardOf(app, fromUrl);
    if (!b) return send(res, 401, '<p style="font:24px system-ui;margin:2em">This board token is not known. Make a new one with <code>npm run board-token</code>.</p>');
    url.searchParams.delete('token');
    const secure = req.headers['x-forwarded-proto'] === 'https' || !!req.headers['cf-ray'] ? '; Secure' : '';
    return redirect(res, url.pathname + url.search, { 'set-cookie': `${COOKIE}=${fromUrl}; Path=/board; Max-Age=315360000; HttpOnly; SameSite=Strict${secure}` });
  }
  const b = boardOf(app, cookieToken(req));
  if (!b) return send(res, 401, '<p style="font:24px system-ui;margin:2em">Open this board once with its address including <code>?token=…</code>.</p>');

  if (req.method === 'GET' && url.pathname === '/board/tag') {
    const u = new URL(url.searchParams.get('u') || '/board', url);
    if (url.searchParams.has('kept')) console.log(`board ${b.name}: back from the page its service worker kept while the server could not be reached`);
    const out = await render(app, b, u);
    res.writeHead(out.status === 200 ? 200 : 404, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
    res.end(out.status === 200 ? tagOf(out.html) : '');
    return;
  }
  if (!url.searchParams.has('auto')) awake.set(b.name, Date.now() + WAKE_MS); // a tap

  if (req.method === 'POST') {
    if (!sameOrigin(req)) return send(res, 403, '<p>Cross-site request</p>');
    const form = await readForm(req);
    if (url.pathname === '/board/done') await markDone(app, b, String(form.key || ''), typeof form.due === 'string' ? form.due : null);
    else if (url.pathname === '/board/dismiss') await dismiss(app, b, form);
    else if (url.pathname === '/board/touch') { app.events.emit('boardTouch', { board: b.name }); return send(res, 204, ''); }
    else return send(res, 404, '<p>Not found</p>');
    return redirect(res, backTo(form.back));
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, '<p>Method not allowed</p>');
  const out = await render(app, b, url, url.searchParams.has('auto'));
  if (out.status !== 200) return send(res, out.status, out.html);
  send(res, 200, out.html.replace(TAG_MARK, tagOf(out.html)), boardCsp(out.html), { [BOARD_HEADER]: '1' });
}

/** What a page looks like: its tag. The page says it (TAG_MARK) and polls /board/tag: when the two
 * differ (a commit, a message's window, the weather, the date, the night) it reloads. A page is
 * rendered once more for this every 30 s; a board is a handful of Spaces, so that is cheap. */
const tagOf = (html: string): string => sha256(html.replace(/ nonce="[^"]*"/g, '')).slice(0, 16);

/** The page at `url` as it would be served now. */
async function render(app: App, b: BoardConfig, url: URL, wait = true): Promise<{ status: number; html: string }> {
  // A tap does not wait for the pull: what it brings shows at the next tag check.
  const pull = Promise.all(boardSpaces(app, b).map(s => s.maybeRefresh()));
  if (wait) await Promise.race([pull, new Promise(r => setTimeout(r, 3000))]);
  const d = boardDay(app, b);
  if (!d) return { status: 500, html: `<p>The board "${b.board ?? b.space}" is not configured.</p>` };
  if (url.pathname !== '/board' && url.pathname !== '/board/week') return { status: 404, html: '<p>Not found</p>' };
  const night = nightState(isNight(b, d.now) && !d.alerts.length, awake.get(b.name) ?? 0, Date.now()); // an alert wakes it
  let html: string;
  if (night.asleep) html = renderNight(d);
  else {
    const w = b.weather ? await app.weather.get(b.weather.latitude, b.weather.longitude, d.home.data.space.timezone, d.now) : null;
    html = url.pathname === '/board/week' ? renderWeek(d, url.searchParams.get('person') || null, { refresh: night.refresh, weather: w })
      : renderFamily(d, w, { refresh: night.refresh });
  }
  return { status: 200, html };
}

/** Commits from the board: no person (a tap could be anyone's), "Via: Board <name>". */
const boardActor = (b: BoardConfig): Actor => ({ email: '', name: 'board', client: `Board ${b.name}`, request: null });

/** Done or undo for one of today's entries: the task itself (one-offs), else its plan line. `due`:
 * the task's date the page showed (a repeating task already past it is not completed again). */
async function markDone(app: App, b: BoardConfig, key: string, due: string | null): Promise<void> {
  const d = boardDay(app, b);
  const e = d && findEntry(d, key);
  if (!d || !e) return; // gone meanwhile: the page shows the current state
  const s = boardSpaces(app, b).find(x => x.id === e.mark.space);
  if (!s) return;
  const m = e.mark;
  if (m.kind === 'task') {
    const t = engine.findTask(s.data, m.id);
    if (e.done) await s.change(`Reopen task: ${short(t.title)}`, boardActor(b), (tx, data) => engine.reopenTask(tx, data, m.id, null));
    else await s.change(`Complete task: ${short(t.title)}`, boardActor(b), (tx, data) => engine.completeTask(tx, data, m.id, due));
    return;
  }
  const op = { op: e.done ? 'undo' as const : 'done' as const, list: m.list, ...(m.index !== undefined ? { index: m.index } : { what: m.what }) };
  await s.change(`Plan ${m.period}: ${op.op} ${short(e.title)}`, boardActor(b), (tx, data) => applyPlanOps(tx, data, m.period, [op], nowStamp(data)));
}

async function dismiss(app: App, b: BoardConfig, form: Record<string, unknown>): Promise<void> {
  const s = boardSpaces(app, b).find(x => x.id === form.space);
  const m = s?.data.messages.get(String(form.id ?? ''));
  if (!s || !m) return; // gone meanwhile
  const now = nowStamp(s.data);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(form.date)) ? String(form.date) : now.slice(0, 10);
  await s.change(`Dismiss message: ${short(m.title)}`, boardActor(b), (tx, data) => dismissMessage(tx, data, m.path, date, now));
}
