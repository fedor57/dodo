// Google Tasks through Google's Tasks MCP server (https://tasksmcp.googleapis.com/mcp/v1): plain
// JSON-RPC over HTTPS with the account's OAuth token. The REST API (tasks/v1) drops a task's time of
// day and cannot read or write recurrence, so dodo uses this one (server/reminders.ts says why it
// matters: Google pushes only for tasks with a date and a time).
// The server is called as an MCP client: `initialize` once per account (its session id is kept when
// it sends one), then `tools/call`. Answers may come as JSON or as a server-sent event stream.
import type { GoogleRule } from '../shared/reminders.ts';

export const TASKS_MCP = 'https://tasksmcp.googleapis.com/mcp/v1';

/** A task as the Tasks MCP server returns it (the fields dodo reads). An occurrence of a recurring
 * task is its own task with its own id; it carries the series' rule. */
export interface GTask {
  id: string;
  title: string;
  description: string;
  completed: boolean;
  deleted: boolean;
  taskListId: string;
  /** "YYYY-MM-DD" */
  scheduledDate: string | null;
  /** "HH:MM:SS" */
  scheduledTime: string | null;
  deadlineDate: string | null;
  recurrenceRule: GoogleRule | null;
  /** ISO time */
  lastModified: string;
}

export interface GList { id: string; title: string }

/** What a task is sent with (create_task / update_task arguments). */
export interface GTaskInput {
  title?: string;
  description?: string;
  scheduledDate?: string;
  scheduledTime?: string;
  deadlineDate?: string;
  recurrenceRule?: GoogleRule;
  timeZone?: string;
  taskListId?: string;
}

/** The Google Tasks of one account: what the reminders sync needs (tests give a fake). */
export interface TasksApi {
  lists(): Promise<GList[]>;
  createList(title: string): Promise<GList>;
  /** every task in every list: open, completed and deleted */
  all(): Promise<GTask[]>;
  create(t: GTaskInput): Promise<GTask>;
  /** updateSeries: the whole series of a recurring task (the answer is its current occurrence) */
  update(id: string, t: GTaskInput, updateSeries?: boolean): Promise<GTask>;
  complete(id: string): Promise<void>;
  uncomplete(id: string): Promise<void>;
  /** series: a recurring task's whole series (Google may refuse it; then the caller ends it) */
  remove(id: string, series?: boolean): Promise<void>;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const strOr = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** A task from the server's JSON, checked. */
export function gtaskOf(x: unknown): GTask | null {
  if (!isObj(x) || typeof x.id !== 'string') return null;
  return {
    id: x.id, title: typeof x.title === 'string' ? x.title : '', description: typeof x.description === 'string' ? x.description : '',
    completed: x.completed === true, deleted: x.deleted === true, taskListId: typeof x.taskListId === 'string' ? x.taskListId : '~default',
    scheduledDate: strOr(x.scheduledDate), scheduledTime: strOr(x.scheduledTime), deadlineDate: strOr(x.deadlineDate),
    recurrenceRule: isObj(x.recurrenceRule) ? x.recurrenceRule as GoogleRule : null,
    lastModified: typeof x.lastModified === 'string' ? x.lastModified : '',
  };
}

/** The JSON-RPC answer in a response body: JSON, or the last `data:` event of an event stream. */
export function rpcAnswer(body: string, contentType: string): unknown {
  if (/text\/event-stream/i.test(contentType)) {
    const events = body.split(/\r?\n\r?\n/).map(e => e.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n')).filter(Boolean);
    for (const e of events.reverse()) { try { const j: unknown = JSON.parse(e); if (isObj(j) && ('result' in j || 'error' in j)) return j; } catch { /* not JSON */ } }
    return null;
  }
  try { return JSON.parse(body) as unknown; } catch { return null; }
}

/** A tool's result: its structured content, or the JSON in its first text part. */
export function toolResult(answer: unknown): unknown {
  if (!isObj(answer)) throw new Error('Google Tasks: no answer');
  if (isObj(answer.error)) throw new Error(`Google Tasks: ${String(answer.error.message ?? 'error')}`);
  const r = answer.result;
  if (!isObj(r)) throw new Error('Google Tasks: no result');
  const text = Array.isArray(r.content) ? r.content.filter(isObj).map(c => (typeof c.text === 'string' ? c.text : '')).join('\n') : '';
  if (r.isError === true) throw new Error(`Google Tasks: ${text.slice(0, 300) || 'refused'}`);
  if (r.structuredContent !== undefined) return r.structuredContent;
  try { return text ? JSON.parse(text) as unknown : {}; } catch { return { text }; }
}

/** The Google Tasks of an account, through the Tasks MCP server. `token` gives a fresh access token. */
export class TasksMcp implements TasksApi {
  private session: string | null = null;
  private ready: Promise<void> | null = null;
  private seq = 0;
  private token: () => Promise<string>;
  private url: string;
  constructor(token: () => Promise<string>, url = TASKS_MCP) { this.token = token; this.url = url; }

  private async post(body: unknown): Promise<{ answer: unknown; status: number }> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${await this.token()}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    };
    if (this.session) headers['mcp-session-id'] = this.session;
    const res = await fetch(this.url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.session = sid;
    const text = await res.text();
    if (!res.ok && res.status !== 400) throw new Error(`Google Tasks: HTTP ${res.status}${res.status === 401 || res.status === 403 ? ' (connect Google Tasks again)' : ''}`);
    return { answer: rpcAnswer(text, res.headers.get('content-type') || ''), status: res.status };
  }

  private init(): Promise<void> {
    this.ready ??= (async () => {
      await this.post({ jsonrpc: '2.0', id: ++this.seq, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'dodo', version: '1' } } });
      await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => {});
    })().catch(e => { this.ready = null; throw e; });
    return this.ready;
  }

  async call(name: string, args: Record<string, unknown>): Promise<unknown> {
    await this.init();
    const { answer, status } = await this.post({ jsonrpc: '2.0', id: ++this.seq, method: 'tools/call', params: { name, arguments: args } });
    if (status === 400 && this.session) { // the session ended: start a new one, once
      this.session = null; this.ready = null;
      await this.init();
      return toolResult((await this.post({ jsonrpc: '2.0', id: ++this.seq, method: 'tools/call', params: { name, arguments: args } })).answer);
    }
    return toolResult(answer);
  }

  async lists(): Promise<GList[]> {
    const r = await this.call('list_task_lists', { pageSize: 100 });
    const items = isObj(r) && Array.isArray(r.taskLists) ? r.taskLists : [];
    return items.filter(isObj).map(l => ({ id: String(l.id ?? ''), title: String(l.title ?? '') })).filter(l => l.id);
  }

  async createList(title: string): Promise<GList> {
    const r = await this.call('create_task_list', { title });
    const l = isObj(r) && isObj(r.taskList) ? r.taskList : r;
    if (!isObj(l) || typeof l.id !== 'string') throw new Error('Google Tasks: no list id in the answer');
    return { id: l.id, title: String(l.title ?? title) };
  }

  async all(): Promise<GTask[]> {
    const out: GTask[] = [];
    let page: string | null = null;
    for (let i = 0; i < 50; i++) {
      const r: unknown = await this.call('list_tasks', { pageSize: 100, filter: { state: 'ALL', includeDeleted: true }, ...(page ? { pageToken: page } : {}) });
      const items = isObj(r) && Array.isArray(r.tasks) ? r.tasks : [];
      for (const x of items) { const t = gtaskOf(x); if (t) out.push(t); }
      page = isObj(r) && typeof r.nextPageToken === 'string' && r.nextPageToken ? r.nextPageToken : null;
      if (!page) break;
    }
    return out;
  }

  private one(r: unknown): GTask {
    const t = gtaskOf(isObj(r) && isObj(r.task) ? r.task : r);
    if (!t) throw new Error('Google Tasks: no task in the answer');
    return t;
  }

  async create(t: GTaskInput): Promise<GTask> { return this.one(await this.call('create_task', { ...t })); }
  async update(id: string, t: GTaskInput, updateSeries = false): Promise<GTask> {
    const { taskListId: _, ...rest } = t;
    return this.one(await this.call('update_task', { taskId: id, ...rest, ...(updateSeries ? { updateSeries: true } : {}) }));
  }
  async complete(id: string): Promise<void> { await this.call('complete_task', { taskId: id }); }
  async uncomplete(id: string): Promise<void> { await this.call('uncomplete_task', { taskId: id }); }
  async remove(id: string, series = false): Promise<void> { await this.call('delete_task', { taskId: id, ...(series ? { deleteSeries: true } : {}) }); }
}
