// A tool call's arguments against the tool's inputSchema, before the tool runs: required, type, enum,
// lists and nested objects. Nothing is converted or guessed: a wrong type is an error, so a client with an
// old tool list cannot write "false" where false was meant. Unknown arguments pass.
import { fail } from './shapes.ts';
import type { JsonSchema, JsonType } from './schema.ts';

const WORDS: Record<JsonType, string> = { string: 'a string', number: 'a number', boolean: 'a boolean', object: 'an object', array: 'a list', null: 'null' };
const OLD_LIST = 'If your tool list is old, reconnect the dodo connector.';

const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const shown = (v: unknown): string => {
  const type = typeOf(v), text = String(v);
  return type === 'null' ? 'null (leave it out instead)' : type === 'array' ? 'a list' : type === 'object' ? 'an object'
    : type === 'string' ? `the string ${JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}…` : text)}` : `the ${type} ${text}`;
};

/** Throws for the first argument that is not what the schema says; `at` names it ("ops[0].rescale"). */
export function checkInput(schema: JsonSchema, value: unknown, at = ''): void {
  const types = Array.isArray(schema.type) ? schema.type : [schema.type], name = at || 'arguments';
  if (!types.some(t => t === typeOf(value))) fail(`${name} must be ${types.map(t => WORDS[t]).join(' or ')}, got ${shown(value)}. ${OLD_LIST}`);
  if (value === 'null' && types.includes('null')) fail(`${name} is the string "null": send null, or "" to clear. ${OLD_LIST}`);
  if (schema.enum && !schema.enum.some(x => x === value)) fail(`${name} must be one of ${schema.enum.join(', ')}, got ${shown(value)}. ${OLD_LIST}`);
  if (Array.isArray(value)) {
    if (schema.items) for (const [i, x] of value.entries()) checkInput(schema.items, x, `${at}[${i}]`);
  } else if (typeof value === 'object' && value !== null) {
    const given = value as Record<string, unknown>, field = (k: string) => (at ? `${at}.${k}` : k);
    for (const k of schema.required ?? []) if (given[k] === undefined) fail(`${field(k)} is required`);
    for (const [k, s] of Object.entries(schema.properties ?? {})) if (given[k] !== undefined) checkInput(s, given[k], field(k));
  }
}
