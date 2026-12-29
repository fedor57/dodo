// Goals: goals/<name>.yaml, one file each (docs/storage-format.md, Goals). A goal says what, a plan
// file says in which periods it is in focus. Its comments are its history, in the format tasks use.
import { parseYaml, dumpYaml } from '../yaml.ts';
import { commentsOut, multiline, names, parseComments, str, trimEnd, LINK_RE } from '../format.ts';
import { isEvent } from './event.ts';
import { splitRef } from '../../shared/ids.ts';
import type { MarkKind } from '../../shared/types.ts';
import type { GoalFile, Yaml, YamlMap } from '../types.ts';

export const GOALS = 'goals';
export const GOAL_KEYS = ['title', 'for', 'links', 'notes', 'comments'];

/** Does a link carry the title it was last seen with? One that may stop leading anywhere without a change here. */
export const keepsTitle = (link: string): boolean => { const { space, path } = splitRef(link); return !!space || isEvent(path); };

/** "goals/x", "x" or "[[goals/x]]" -> "goals/x" */
export const goalPath = (ref: string): string => {
  const p = ref.trim().replace(/^\[\[(.*)\]\]$/, '$1').trim();
  return p.startsWith(`${GOALS}/`) ? p : `${GOALS}/${p}`;
};
export const goalName = (path: string): string => path.slice(GOALS.length + 1);

/** text: the file; path: repo-relative without ".yaml" (goals/<name>). */
export function parseGoal(text: string, path: string): GoalFile {
  const y = parseYaml(text);
  const extra: YamlMap = {};
  for (const [k, v] of Object.entries(y)) if (!GOAL_KEYS.includes(k)) extra[k] = v;
  const titles: Record<string, string> = {};
  for (const x of names(y.links)) for (const [, target = '', label] of x.matchAll(LINK_RE)) if (label && keepsTitle(target.trim())) titles[target.trim()] = label.slice(1).trim();
  return {
    path, title: str(y.title)?.trim() || goalName(path),
    for: names(y.for).map(x => goalName(goalPath(x))),
    links: [...new Set(names(y.links).map(x => x.replace(LINK_RE, '$1').trim()))], titles,
    notes: trimEnd(str(y.notes)) || null, comments: parseComments(y.comments), extra,
  };
}

export function serializeGoal(g: GoalFile): string {
  const out: Record<string, Yaml> = { title: g.title };
  if (g.for.length) out.for = g.for;
  if (g.links.length) out.links = g.links.map(l => `[[${l}${g.titles[l] ? `|${g.titles[l].replace(/[\]|\n]/g, ' ')}` : ''}]]`);
  for (const k of Object.keys(g.extra)) if (!(k in out)) out[k] = g.extra[k]!;
  if (g.notes) out.notes = multiline(g.notes);
  if (g.comments.length) out.comments = commentsOut(g.comments);
  return dumpYaml(out);
}

// ---------- a comment as a record ----------
const SIGN: Record<MarkKind, string> = { progress: '+ ', result: '★ ', note: '' };
const ITEM_LINK = /^\[\[((?:[^\s:/[\]|]+:)?(?:inbox|projects|archive|sources)\/[^\]|\n]+?)(?:\|[^\]\n]*)?\]\]\s*/;

/** task: the comment stands for the own mark of this task or calendar event of the same day (a raised one). */
export function readRecord(text: string): { kind: MarkKind; task: string | null; text: string } {
  const kind: MarkKind = /^\+\s/.test(text) ? 'progress' : /^★\uFE0F?(\s|$)/.test(text) ? 'result' : 'note';
  if (kind === 'note') return { kind, task: null, text };
  const rest = text.replace(/^(\+|★\uFE0F?)\s*/, '');
  const link = ITEM_LINK.exec(rest);
  return { kind, task: link ? link[1]!.trim() : null, text: link ? rest.slice(link[0].length) : rest };
}

export function writeRecord(r: { kind: MarkKind; task: string | null; text: string }): string {
  let text = r.text.trim();
  // A note that starts like a mark would be read back as one.
  while (r.kind === 'note' && readRecord(text).kind !== 'note') text = text.replace(/^(\+|★\uFE0F?)\s*/, '');
  return SIGN[r.kind] + (r.task && r.kind !== 'note' ? `[[${r.task}]] ` : '') + text;
}
