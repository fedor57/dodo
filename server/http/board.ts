// The wall board over HTTP (docs/board.md §2, §6). Not behind the browser sign-in: a device token
// opens it (config.boards; only its SHA-256 is kept). The token comes once in the URL
// (/board?token=…), is kept in a cookie for /board only, and can read the board and mark its
// entries done, nothing else:
//   GET  /board                 the family day (the night screen in the quiet hours)
//   ?auto=1 on any page         an automatic load (refresh, idle): does not wake the board at night
//   GET  /board/week?person=e   a person's week (no person: everyone's)
//   POST /board/done            key=<entry key>: done / undo one of today's entries
//   POST /board/dismiss         space, index, text: remove a message
//   POST /board/touch           any touch (at most every 30 s): emits boardTouch (server/events.ts)
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import * as engine from '../engine.ts';
import { applyPlanOps, nowStamp } from '../plans.ts';
import { dismissMessage } from '../messages.ts';
import { BOARD_HEADER, WAKE_MS, boardDay, boardCsp, boardSpaces, findEntry, isNight, nightState, renderFamily, renderNight, renderWeek } from '../board.ts';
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

export async function serveBoard(app: App, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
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

  if (!url.searchParams.has('auto')) awake.set(b.name, Date.now() + WAKE_MS); // a tap

  if (req.method === 'POST') {
    if (!sameOrigin(req)) return send(res, 403, '<p>Cross-site request</p>');
    const form = await readForm(req);
    if (url.pathname === '/board/done') await markDone(app, b, String(form.key || ''));
    else if (url.pathname === '/board/dismiss') await dismiss(app, b, form);
    else if (url.pathname === '/board/touch') { app.events.emit('boardTouch', { board: b.name }); return send(res, 204, ''); }
    else return send(res, 404, '<p>Not found</p>');
    return redirect(res, backTo(form.back));
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, '<p>Method not allowed</p>');

  await Promise.race([Promise.all(boardSpaces(app, b).map(s => s.maybeRefresh())), new Promise(r => setTimeout(r, 3000))]);
  const d = boardDay(app, b);
  if (!d) return send(res, 500, `<p>The board's Space "${b.space}" is not configured.</p>`);
  if (url.pathname !== '/board' && url.pathname !== '/board/week') return send(res, 404, '<p>Not found</p>');
  const night = nightState(isNight(b, d.now), awake.get(b.name) ?? 0, Date.now());
  let html: string;
  if (night.asleep) html = renderNight(d);
  else {
    const w = b.weather ? await app.weather.get(b.weather.latitude, b.weather.longitude, d.home.data.space.timezone, d.now) : null;
    html = url.pathname === '/board/week' ? renderWeek(d, url.searchParams.get('person') || null, { refresh: night.refresh, weather: w })
      : renderFamily(d, w, { refresh: night.refresh });
  }
  send(res, 200, html, boardCsp(html), { [BOARD_HEADER]: '1' });
}

/** Commits from the board: no person (a tap could be anyone's), "Via: Board <name>". */
const boardActor = (b: BoardConfig): Actor => ({ email: '', name: 'board', client: `Board ${b.name}`, request: null });

/** Done or undo for one of today's entries: the task itself (one-offs), else its plan line. */
async function markDone(app: App, b: BoardConfig, key: string): Promise<void> {
  const d = boardDay(app, b);
  const e = d && findEntry(d, key);
  if (!d || !e) return; // gone meanwhile: the page shows the current state
  const s = boardSpaces(app, b).find(x => x.id === e.mark.space);
  if (!s) return;
  const m = e.mark;
  if (m.kind === 'task') {
    const t = engine.findTask(s.data, m.id);
    if (e.done) await s.change(`Reopen task: ${short(t.title)}`, boardActor(b), (tx, data) => engine.reopenTask(tx, data, m.id, null));
    else await s.change(`Complete task: ${short(t.title)}`, boardActor(b), (tx, data) => engine.completeTask(tx, data, m.id));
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
