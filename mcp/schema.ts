// Tools and prompts as MCP lists them, the tools' arguments, and the input schema pieces they share.
import { BATCH_OPS, ISSUE_LABELS } from '../shared/types.ts';
import type { BatchOpName } from '../shared/types.ts';

type JsonType = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null';
/** The part of JSON Schema the tool inputs use. */
export interface JsonSchema {
  type: JsonType | JsonType[];
  description?: string;
  enum?: string[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
}
export interface ObjectSchema extends JsonSchema {
  type: 'object';
  properties: Record<string, JsonSchema>;
}
/** A tool call's arguments as the client sent them. */
export type ToolInput = { [key: string]: unknown };
/** A tool. `run` takes the arguments its inputSchema describes (A); they are not validated
 * against the schema, so A is a promise of the client, as in the JavaScript version. */
export interface Tool<A = ToolInput> {
  name: string;
  description: string;
  inputSchema: ObjectSchema;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  // a method (bivariant parameter): the table holds tools with different argument types
  run(a: A): Promise<unknown>;
}
export interface Prompt {
  name: string;
  description: string;
  arguments: { name: string; description: string; required: boolean }[];
  messages(a: ToolInput): { role: 'user'; content: { type: 'text'; text: string } }[];
}

// Tool arguments, as the schemas below describe them.
export type TaskFieldArgs = {
  title?: string; due?: string | null; repeat?: string | null; deadline?: string | null; priority?: string | null;
  project?: string | null; section?: string | null; parent?: string | null; assignee?: string | string[] | null;
  notes?: string | null; source?: string | null;
};
export type RequestArg = { request?: number };
export type RefArgs = { space: string; id: string } & RequestArg;
export type IssueArgs = { space: string; number: number };
export type OperationArgs = TaskFieldArgs & RequestArg & { op: BatchOpName; id?: string; as?: string; text?: string };

export const S = (type: JsonType, description: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type, description, ...extra });
export const STR_OR_NULL = (d: string): JsonSchema => ({ type: ['string', 'null'], description: d });
/** A choice of words: "a | b | c", and the words as its enum. */
const oneOf = (words: readonly string[]): JsonSchema => S('string', words.join(' | '), { enum: [...words] });
export const TASK_FIELDS: Record<keyof TaskFieldArgs, JsonSchema> = {
  title: S('string', 'One line.'),
  due: STR_OR_NULL('When to work on it (the plan): YYYY-MM-DD or YYYY-MM-DD HH:MM, Space timezone. null clears it (and repeat).'),
  repeat: STR_OR_NULL('Recurrence phrase, e.g. "every 25th", "every mon,wed", "every! 3 days"; due is the current occurrence.'),
  deadline: STR_OR_NULL('Hard date YYYY-MM-DD. null clears it.'),
  priority: STR_OR_NULL('p1 (highest), p2, p3 or none.'),
  project: STR_OR_NULL('Project id (e.g. "projects/money/bills") or name; "inbox" or null for the Inbox.'),
  section: STR_OR_NULL('Section name within the project; null for none.'),
  parent: STR_OR_NULL('Id of the parent task, to make this a sub-task; null to un-nest.'),
  assignee: { type: ['string', 'array', 'null'], items: { type: 'string' }, description: 'Who takes part: a member name or email, or a list of them for a shared task (one done for all); null or [] for none.' },
  notes: STR_OR_NULL('Markdown. Link other items as [[projects/home/fix-the-sink]].'),
  source: STR_OR_NULL('Where it came from: a URL or a word (email, Todoist). With request, it defaults to the issue.'),
};
export const REQUEST = { request: S('number', 'The request (issue number in this Space) this change is for: the commit gets "Refs #N". Always pass it while processing a request.') };
export const REF = { space: S('string', 'Space id (see dodo_overview).'), id: S('string', 'Task id: its path, e.g. "projects/home/fix-the-sink".') };
export const ISSUE = { space: S('string', 'Space id.'), number: S('number', 'Issue number.') };
export const STATE = oneOf(ISSUE_LABELS);
export const BATCH_OP = oneOf(BATCH_OPS);
