// Goals: goals/<name>.yaml, one file each (docs/storage-format.md, Goals). A goal says what, a plan
// file says in which periods it is in focus. `vision` is what it looks like when it is so, `results` what
// it aims for, reached or not, `progress` what was done; comments are thoughts, in the format tasks use.
import { parseYaml, dumpYaml, isPlainObject } from '../yaml.ts';
import { commentsOut, multiline, names, normStamp, parseComments, str, trimEnd, LINK_RE } from '../format.ts';
import { isEvent } from './event.ts';
import { splitRef } from '../../shared/ids.ts';
import type { GoalFile, GoalItem, TaskComment, Yaml, YamlMap } from '../types.ts';

export const GOALS = 'goals';
export const GOAL_KEYS = ['title', 'vision', 'for', 'links', 'results', 'progress', 'comments'];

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
    vision: trimEnd(str(y.vision)) || null, items: sortedItems([...itemsOf('result', y.results), ...itemsOf('progress', y.progress)]), comments: parseComments(y.comments), extra,
  };
}

export function serializeGoal(g: GoalFile): string {
  const out: Record<string, Yaml> = { title: g.title };
  if (g.vision) out.vision = multiline(g.vision);
  if (g.for.length) out.for = g.for;
  if (g.links.length) out.links = g.links.map(l => `[[${l}${g.titles[l] ? `|${g.titles[l].replace(/[\]|\n]/g, ' ')}` : ''}]]`);
  for (const k of Object.keys(g.extra)) if (!(k in out)) out[k] = g.extra[k]!;
  for (const [key, kind] of [['results', 'result'], ['progress', 'progress']] as const) {
    const list = g.items.filter(i => i.kind === kind);
    if (list.length) out[key] = list.map(i => multiline(writeItem(i)));
  }
  if (g.comments.length) out.comments = commentsOut(g.comments);
  return dumpYaml(out, 0, new Set(['results', 'progress'])); // one item per line
}

// ---------- items: progress and results ----------
const ITEM_LINK = /^\[\[((?:[^\s:/[\]|]+:)?(?:inbox|projects|archive|sources)\/[^\]|\n]+?)(?:\|[^\]\n]*)?\]\]\s*/;
const ITEM = /^(\d{4}-\d{2}-\d{2}(?: \d{1,2}:\d{2})?)?\s*(?:[☆★✓✔]\uFE0F?(?=\s|$))?\s*([\s\S]*)$/;

/** A line of `results` or `progress`: "2027-01-10 ★ [[projects/music/gig]] text", "2027-01-04 19:30 ✓ text",
 * "☆ text". The list says what it is and the date that it happened, so the signs may be left out by hand. */
export function readItem(kind: GoalItem['kind'], text: string): GoalItem {
  const [, date, rest = ''] = ITEM.exec(text.trim())!, link = ITEM_LINK.exec(rest), at = normStamp(date) ?? '';
  return { at, kind, open: kind === 'result' && !at, task: link ? link[1]!.trim() : null, text: link ? rest.slice(link[0].length) : rest };
}
export const writeItem = (i: GoalItem): string =>
  [i.open ? '' : i.at, i.kind === 'progress' ? '✓' : i.open ? '☆' : '★', i.task && `[[${i.task}]]`, i.text.trim()].filter(Boolean).join(' ');

/** What happened by its time, then the results not reached yet in the order they were named. */
export const sortedItems = (list: GoalItem[]): GoalItem[] =>
  list.toSorted((a, b) => Number(a.open) - Number(b.open) || (a.open ? 0 : a.at.localeCompare(b.at)));

function itemsOf(kind: GoalItem['kind'], list: Yaml | undefined): GoalItem[] {
  // Unquoted text with ": " in it reads as a map.
  const text = (v: Yaml) => (isPlainObject(v) ? Object.entries(v).map(([k, x]) => `${k}: ${trimEnd(x)}`).join('\n') : trimEnd(v));
  return (Array.isArray(list) ? list : []).map(v => readItem(kind, text(v)));
}
