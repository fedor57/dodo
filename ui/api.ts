// The JSON API client: requests, loading the state, optimistic changes.
import { S, hooks, rerender } from './core.ts';
import type { StateResponse, Renamed } from '../shared/types.ts';

/** Errors thrown by api(): the HTTP status when the server answered. */
export type ApiError = Error & { status?: number };

// T: the shape the caller expects back (the server's JSON is not checked).
export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: method === 'GET' ? {} : { 'content-type': 'application/json' }, // the server requires JSON for every change
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json: unknown = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((json as { error?: string }).error || `${res.status} ${res.statusText}`), { status: res.status });
  return json as T;
}

// ifChanged: ask with the last tag; returns false (and changes nothing) when nothing changed.
export async function loadState({ ifChanged = false }: { ifChanged?: boolean } = {}): Promise<boolean> {
  const st = await api<StateResponse>('GET', '/api/state' + (ifChanged && S.stateTag ? `?since=${encodeURIComponent(S.stateTag)}` : ''));
  S.loadedAt = Date.now();
  if (st.unchanged) return false;
  S.stateTag = st.tag;
  S.user = st.user;
  S.github = st.github;
  S.auth = st.auth;
  S.reminders = st.reminders;
  S.spaces = st.spaces.map(({ projects, sections, tasks, ...meta }) => meta);
  S.projects = st.spaces.flatMap(s => s.projects.map(p => ({ ...p, space: s.id })));
  S.sections = st.spaces.flatMap(s => s.sections.map(x => ({ ...x, space: s.id })));
  S.tasks = st.spaces.flatMap(s => s.tasks.map(t => ({ ...t, space: s.id })));
  return true;
}

// Run an optimistic change: apply locally, call the server, reconcile or roll back.
// quiet: don't reload the state after it; silent: the caller shows the error.
export async function mutate<T>(apply: (() => void) | null, call: () => Promise<T>, { quiet = false, silent = false }: { quiet?: boolean; silent?: boolean } = {}): Promise<T> {
  const snapshot = { tasks: S.tasks, projects: S.projects, sections: S.sections };
  S.tasks = S.tasks.map(t => ({ ...t }));
  S.projects = S.projects.map(p => ({ ...p }));
  S.sections = S.sections.map(x => ({ ...x }));
  apply?.();
  rerender();
  try {
    const res = await call();
    const renamed = (res as { renamed?: Renamed } | null | undefined)?.renamed; // task and project changes report renames
    if (renamed) S.renames[renamed.from] = renamed.to;
    if (!quiet) { await loadState(); rerender(); }
    return res;
  } catch (e) {
    Object.assign(S, snapshot);
    rerender();
    if (!silent) hooks.toast?.((e as Error).message, { error: true });
    throw e;
  }
}
