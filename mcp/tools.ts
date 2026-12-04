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
import { planTools } from './tools/plans.ts';
import type { Api } from './context.ts';
import type { RpcResponse } from './rpc.ts';
import type { Tool } from './schema.ts';

export type { Api } from './context.ts';
export type { RpcResponse } from './rpc.ts';
export type { JsonSchema, ObjectSchema, Tool, ToolInput } from './schema.ts';
export { INSTRUCTIONS, VERSION } from './rpc.ts';

export function createMcp({ api }: { api: Api }): (msg: unknown) => Promise<RpcResponse | null> {
  const c = createContext(api);
  // tools/list keeps this order
  const TOOLS: Tool[] = [...overviewTools(c), ...taskTools(c), ...planTools(c), ...projectTools(c), ...requestTools(c), syncTool(c)];
  return rpcHandler(TOOLS, PROMPTS);
}
