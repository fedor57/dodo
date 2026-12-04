// The JSON API's routes: a pattern per route ("/api/tasks/:space/:id"), run for a signed-in user.
// HTTP requests (server.ts) and, in-process, the remote MCP (http/mcp.ts) both go through dispatch.
// Every route is declared in Endpoints (shared/types.ts); a handler must return its response type.
import { errorReply, fail } from '../errors.ts';
import type { Api } from '../../mcp/tools.ts';
import type { Endpoint, HttpMethod, PathOf, ResponseOf } from '../../shared/types.ts';
import type { Body, User } from '../types.ts';

export interface Ctx { user: User; params: Record<string, string>; body: Body; query: Record<string, string> }
export type Handler<R = unknown> = (ctx: Ctx) => R | Promise<R>;

export interface Router {
  route<M extends HttpMethod, P extends PathOf<M>>(method: M, pattern: P, handler: Handler<ResponseOf<`${M} ${P}`>>): void;
  /** Run the route for a request (404 when there is none). */
  dispatch(user: User, method: string, pathname: string, query: Record<string, string>, body: Body): Promise<unknown>;
}

export function createRouter(): Router {
  const routes: { method: string; re: RegExp; handler: Handler }[] = [];
  return {
    route(method, pattern, handler) {
      routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });
    },
    async dispatch(user, method, pathname, query, body) {
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = r.re.exec(pathname);
        if (!m) continue;
        const params = Object.fromEntries(Object.entries(m.groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
        return r.handler({ user, params, body, query });
      }
      fail(404, 'Not found');
    },
  };
}

// The remote MCP's view of the API: the same routes and checks, as the token's person and client.
export const inProcessApi = (router: Router, user: User): Api => async <K extends Endpoint>(endpoint: K, url: string, body?: object): Promise<ResponseOf<K>> => {
  const method = endpoint.slice(0, endpoint.indexOf(' '));
  const u = new URL(url, 'http://x');
  try {
    const out = await router.dispatch(user, method, u.pathname, Object.fromEntries(u.searchParams), method === 'GET' ? {} : (body || {}) as Body);
    return JSON.parse(JSON.stringify(out ?? null)) as ResponseOf<K>; // the same shape as over HTTP
  } catch (e) {
    throw new Error(errorReply(e).message);
  }
};
