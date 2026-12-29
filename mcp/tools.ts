// dodo MCP: tools, prompts and the JSON-RPC handler, independent of the transport.
// createMcp({ api }) -> handle(message) => response | null. `api(endpoint, url, body)` calls the dodo
// API as the signed-in person (over HTTP for the stdio server, in-process inside the dodo server).
// The pieces: rpc.ts (JSON-RPC), schema.ts (tool and input schema types), shapes.ts (what the
// agent sees), context.ts (the API and lookups), tools/*.ts (the tools), prompts.ts.
import { createContext } from './context.ts';
import { PROMPTS } from './prompts.ts';
import { rpcHandler } from './rpc.ts';
import { overviewTools, syncTool } from './tools/overview.ts';
import { projectTools } from './tools/projects.ts';
import { requestTools } from './tools/requests.ts';
import { taskTools } from './tools/tasks.ts';
import { goalTools } from './tools/goals.ts';
import { planTools } from './tools/plans.ts';
import { eventTools } from './tools/events.ts';
import { reminderTools } from './tools/reminders.ts';
import type { Api } from './context.ts';
import type { RpcResponse } from './rpc.ts';
import type { Tool, ToolAnnotations } from './schema.ts';

export type { Api } from './context.ts';
export type { RpcResponse } from './rpc.ts';
export type { JsonSchema, ObjectSchema, Tool, ToolInput } from './schema.ts';
export { INSTRUCTIONS, VERSION } from './rpc.ts';

// Each tool's title and hints, for clients that show them or ask before writes (one place, so none is
// forgotten: an unset hint means "may destroy, reaches outside"). openWorldHint: it touches GitHub
// (requests are issues, sync pushes) or text from people outside the Space.
const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
export const ANNOTATE: Record<string, ToolAnnotations> = {
  dodo_overview: { title: 'Spaces and projects', ...READ },
  dodo_guide: { title: 'Guide for agents', ...READ },
  dodo_list_tasks: { title: 'List tasks', ...READ },
  dodo_list_completed: { title: 'List completed tasks', ...READ },
  dodo_get_task: { title: 'Get a task', ...READ },
  dodo_create_task: { title: 'Create a task', ...WRITE },
  dodo_quick_add: { title: 'Quick-add a task', ...WRITE },
  dodo_update_task: { title: 'Update a task', ...WRITE, idempotentHint: true },
  dodo_complete_task: { title: 'Complete a task', ...WRITE },
  dodo_reopen_task: { title: 'Reopen a task', ...WRITE, idempotentHint: true },
  dodo_comment: { title: 'Comment on a task', ...WRITE },
  dodo_move_task_to_space: { title: 'Move a task to another Space', ...WRITE },
  dodo_delete_task: { title: 'Delete a task', ...WRITE, destructiveHint: true },
  dodo_apply: { title: 'Several task changes as one commit', ...WRITE, destructiveHint: true },
  dodo_plan_get: { title: 'Get a plan', ...READ },
  dodo_plan_apply: { title: 'Change a plan', ...WRITE },
  dodo_goals_get: { title: 'Goals of a period', ...READ },
  dodo_goal_get: { title: 'Get a goal', ...READ },
  dodo_goal_save: { title: 'Add or change a goal', ...WRITE },
  dodo_goal_delete: { title: 'Delete a goal', ...WRITE, destructiveHint: true },
  dodo_goal_mark: { title: 'Record progress or a result', ...WRITE, destructiveHint: true },
  dodo_goals_plan: { title: 'Choose the goals of a period', ...WRITE },
  dodo_list_events: { title: 'List calendar events', ...READ },
  dodo_update_event: { title: 'Set who an event is for', ...WRITE, idempotentHint: true },
  dodo_messages: { title: 'Messages on the board', ...WRITE },
  dodo_google_tasks: { title: 'Your Google tasks not in dodo', ...READ, openWorldHint: true },
  dodo_google_task_adopt: { title: 'Bring a Google task into dodo', ...WRITE, openWorldHint: true },
  dodo_create_project: { title: 'Create a project', ...WRITE },
  dodo_update_project: { title: 'Update a project', ...WRITE, idempotentHint: true },
  dodo_requests: { title: 'Open requests', ...READ, openWorldHint: true },
  dodo_get_request: { title: 'Get a request', ...READ, openWorldHint: true },
  dodo_request_reply: { title: 'Reply to a request', ...WRITE, openWorldHint: true },
  dodo_request_state: { title: 'Set a request\'s state', ...WRITE, idempotentHint: true, openWorldHint: true },
  dodo_request_close: { title: 'Close a request', ...WRITE, openWorldHint: true },
  dodo_sync: { title: 'Sync now', ...WRITE, idempotentHint: true, openWorldHint: true },
};

export function createMcp({ api }: { api: Api }): (msg: unknown) => Promise<RpcResponse | null> {
  const c = createContext(api);
  // tools/list keeps this order
  const TOOLS: Tool[] = [...overviewTools(c), ...taskTools(c), ...planTools(c), ...goalTools(c), ...eventTools(c), ...reminderTools(c), ...projectTools(c), ...requestTools(c), syncTool(c)]
    .map(t => ({ ...t, annotations: ANNOTATE[t.name] ?? { title: t.name } }));
  return rpcHandler(TOOLS, PROMPTS);
}
