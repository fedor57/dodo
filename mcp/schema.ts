// Tools and prompts as MCP lists them, the tools' arguments, and the input schema pieces they share.
import { BATCH_OPS, ISSUE_LABELS } from '../shared/types.ts';
import type { BatchOpName } from '../shared/types.ts';

export type JsonType = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null';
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
/** A tool call's arguments: as the client sent them, checked against the inputSchema before `run`. */
export type ToolInput = { [key: string]: unknown };
/** A tool. `run` takes the arguments its inputSchema describes (A). rpc.ts checks every call against
 * the schema first (check.ts), so A holds as far as the schema says the same: keep the two in step.
 * Arguments the schema does not name are not checked. */
export interface Tool<A = ToolInput> {
  name: string;
  description: string;
  inputSchema: ObjectSchema;
  /** MCP tool hints. Unset, a client must assume a tool may destroy data and reach outside
   * (destructiveHint and openWorldHint default to true), so every tool sets them: see ANNOTATE. */
  annotations?: ToolAnnotations;
  // a method (bivariant parameter): the table holds tools with different argument types
  run(a: A): Promise<unknown>;
}
export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}
export interface Prompt {
  name: string;
  description: string;
  arguments: { name: string; description: string; required: boolean }[];
  messages(a: ToolInput): { role: 'user'; content: { type: 'text'; text: string } }[];
}

// Tool arguments, as the schemas below describe them.
export type TaskFieldArgs = {
  title?: string; due?: string | null; repeat?: string | null; deadline?: string | null; priority?: string | null; size?: string | null;
  project?: string | null; section?: string | null; parent?: string | null; who?: string | string[] | null;
  notes?: string | null; source?: string | null; name?: string | null; at?: string | null; cadence?: string | null;
  aim?: string | null; days?: string | string[] | null; slot?: string | null; effort?: string | null; rotate?: string | null; until?: string | null;
  remind?: string | string[] | null; remind_at?: string | null;
};
export type RequestArg = { request?: number };
export type RefArgs = { space: string; id: string } & RequestArg;
export type IssueArgs = { space: string; number: number };
export type OperationArgs = TaskFieldArgs & RequestArg & { op: BatchOpName; id?: string; as?: string; text?: string; occurrence?: string };

export const S = (type: JsonType, description: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type, description, ...extra });
export const STR_OR_NULL = (d: string): JsonSchema => ({ type: ['string', 'null'], description: d });
/** A choice of words: "a | b | c", and the words as its enum. */
const oneOf = (words: readonly string[]): JsonSchema => S('string', words.join(' | '), { enum: [...words] });
export const TASK_FIELDS: Record<keyof TaskFieldArgs, JsonSchema> = {
  title: S('string', 'The shortest form that names it for someone who knows the context, usually 2-3 words ("Dentist Sam", "Council tax"), not a sentence; details (what, why, with whom, amounts, links) go in notes.'),
  due: STR_OR_NULL('When to work on it (the plan): YYYY-MM-DD or YYYY-MM-DD HH:MM, Space timezone. null clears it (and repeat).'),
  repeat: STR_OR_NULL('Recurrence phrase, e.g. "every 25th", "every mon,wed", "every! 3 days"; due is the current occurrence.'),
  deadline: STR_OR_NULL('Hard date YYYY-MM-DD. null clears it.'),
  priority: STR_OR_NULL('p1 (highest), p2, p3 or none.'),
  size: STR_OR_NULL('How much work the whole thing is, by eye: S, M or L (not a duration: that is effort). Set only when a person asks. Never guess it, and don\'t suggest filling it in. null clears it.'),
  project: STR_OR_NULL('Project id (e.g. "projects/money/bills") or name; "inbox" or null for the Inbox.'),
  section: STR_OR_NULL('Section name within the project; null for none.'),
  parent: STR_OR_NULL('Id of the parent task, to make this a sub-task; null to un-nest.'),
  who: { type: ['string', 'array', 'null'], items: { type: 'string' }, description: 'Who it concerns: "All", a member name or email, or a list of them (one done for all). null or [] = not decided yet (shown as everyone).' },
  name: STR_OR_NULL('What the family calls the thing, 1-2 words, at most 30 characters ("Kiefer" for "Go with Sam to the Anselm Kiefer exhibition"): shown on dashboard boxes and the wall board in place of the title. Rarely needed with a short title: write one only when the title is longer than about 20 characters; never replace one that is set.'),
  at: STR_OR_NULL('Fixed time agreed with others: "2026-12-03 10:00" (once) or "every tue 17:00" (a routine). Never moved by the planner.'),
  cadence: STR_OR_NULL('Soft interval of a routine: "weekly", "4 days". Waiting makes it stale, never overdue.'),
  aim: STR_OR_NULL('Weekly target of a routine: "5x/week", "3h/week". No debt, no streaks.'),
  days: { type: ['string', 'array', 'null'], items: { type: 'string' }, description: 'Preferred weekdays: ["mon", "wed"], "weekdays", "weekends".' },
  slot: STR_OR_NULL('The part of the day it is planned for: one of the Space slots (dodo_overview), or morning, day (the main part, between morning and evening) or evening in a Space without slots. An effort with a slot shows in Now on the person\'s board during that part of the day.'),
  effort: STR_OR_NULL('Duration of one go: "30m", "1h30m".'),
  rotate: STR_OR_NULL('With several people in who: take turns, "weekly".'),
  until: STR_OR_NULL('YYYY-MM-DD: a repeating task or routine is planned up to this date (e.g. a term). It stops there; a week before, Review asks whether to extend it. null: no end.'),
  notes: STR_OR_NULL('Markdown. Link other items as [[projects/home/fix-the-sink]].'),
  remind: { type: ['string', 'array', 'null'], items: { type: 'string' }, description: 'Who gets a push on their phone (through their own Google Tasks): member names, one by one (there is no "All"; only members with Google Tasks connected get it). Only when someone asks to be reminded. null or [] = no reminder.' },
  remind_at: STR_OR_NULL('When the push comes: "HH:MM" on the planned day, or "YYYY-MM-DD HH:MM". Default: due\'s time, else the slot\'s start, else the person\'s default (09:00 weekdays, 10:00 weekends); a task with only a deadline is reminded on the deadline day.'),
  source: STR_OR_NULL('Where it came from: a URL or a word (email, Todoist). With request, it defaults to the issue.'),
};
export const OCCURRENCE = 'one completed occurrence of a repeating task, by the due date it had (dodo_get_task, ticks): YYYY-MM-DD, or YYYY-MM-DD HH:MM';
export const REQUEST = { request: S('number', 'The request (issue number in this Space) this change is for: the commit gets "Refs #N". Always pass it while processing a request.') };
export const REF = { space: S('string', 'Space id (see dodo_overview).'), id: S('string', 'Task id: its path, e.g. "projects/home/fix-the-sink".') };
export const ISSUE = { space: S('string', 'Space id.'), number: S('number', 'Issue number.') };
export const STATE = oneOf(ISSUE_LABELS);
export const BATCH_OP = oneOf(BATCH_OPS);
