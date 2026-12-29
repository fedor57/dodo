// What an agent is doing, in a few words, from the tool it calls: shown live in the app next to the
// request while a run dodo started is working (server/assistants.ts). Titles come from the tool's
// arguments or result; anything unexpected is just "Working in dodo".
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const quoted = (x: unknown): string => (typeof x === 'string' && x.trim() ? ` “${x.trim().slice(0, 60)}”` : '');

const STEPS: Record<string, (a: Record<string, unknown>) => string> = {
  dodo_guide: () => 'Reading the rules',
  dodo_overview: () => 'Looking at your projects',
  dodo_requests: () => 'Checking requests',
  dodo_get_request: () => 'Reading the request',
  dodo_request_state: () => 'Reading the request',
  dodo_list_tasks: a => (a.search ? `Looking for${quoted(a.search)}` : 'Looking through tasks'),
  dodo_list_completed: () => 'Looking at what was done',
  dodo_get_task: () => 'Checking a task',
  dodo_list_events: () => 'Looking at the calendar',
  dodo_plan_get: () => 'Looking at the plan',
  dodo_plan_apply: () => 'Changing the plan',
  dodo_goals_get: () => 'Looking at your goals',
  dodo_goal_get: () => 'Looking at a goal',
  dodo_goal_save: a => (a.goal ? 'Changing a goal' : `Adding the goal${quoted(a.title)}`),
  dodo_goal_delete: () => 'Deleting a goal',
  dodo_goal_mark: () => 'Writing down what happened',
  dodo_goals_plan: () => 'Choosing goals',
  dodo_create_task: a => `Adding${quoted(a.title) || ' a task'}`,
  dodo_quick_add: () => 'Adding a task',
  dodo_update_task: () => 'Changing a task',
  dodo_complete_task: () => 'Completing a task',
  dodo_delete_task: () => 'Deleting a task',
  dodo_apply: () => 'Making the changes',
  dodo_request_reply: a => (a.state === 'needs-you' ? 'Writing a question' : 'Writing a reply'),
  dodo_request_close: () => 'Writing the report',
};
const DONE: Record<string, string> = { dodo_create_task: 'Added', dodo_quick_add: 'Added', dodo_update_task: 'Changed', dodo_complete_task: 'Completed' };

/** A tools/call message -> its step; null for any other message. */
export function stepOf(msg: unknown): string | null {
  if (!isObj(msg) || msg.method !== 'tools/call' || !isObj(msg.params)) return null;
  const { name, arguments: args } = msg.params;
  const step = typeof name === 'string' && Object.hasOwn(STEPS, name) ? STEPS[name] : undefined;
  return step ? step(isObj(args) ? args : {}) : 'Working in dodo';
}

/** After the call: the step in the past with the task's title ("Changed “Dentist”"), when there is one. */
export function stepDone(msg: unknown, reply: unknown): string | null {
  const name = isObj(msg) && isObj(msg.params) ? String(msg.params.name) : '';
  const result = isObj(reply) && isObj(reply.result) && !reply.result.isError ? reply.result.content : null;
  const text: unknown = Array.isArray(result) && isObj(result[0]) ? result[0].text : null;
  if (!Object.hasOwn(DONE, name) || typeof text !== 'string') return null;
  try { const t: unknown = JSON.parse(text); return isObj(t) && t.title ? `${DONE[name]}${quoted(t.title)}` : null; } catch { return null; }
}
