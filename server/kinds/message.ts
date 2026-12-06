// Messages for the board: messages/<name>.yaml, one file each (docs/storage-format.md, Messages; the
// rules of `at` and `until` are in shared/messages.ts). The keys follow a task file's.
import { parseYaml, dumpYaml } from '../yaml.ts';
import { str, trimEnd, multiline } from '../format.ts';
import { parsePeople, peopleOut } from './task.ts';
import type { Yaml, YamlMap, MessageFile } from '../types.ts';

export { MESSAGES } from '../../shared/messages.ts';
export const MESSAGE_KEYS = ['title', 'who', 'at', 'until', 'alert', 'by', 'notes'];

/** text: the file; path: repo-relative without ".yaml" (messages/<name>). */
export function parseMessage(text: string, path: string): MessageFile {
  const y = parseYaml(text);
  const extra: YamlMap = {};
  for (const [k, v] of Object.entries(y)) if (!MESSAGE_KEYS.includes(k)) extra[k] = v;
  return {
    path, title: str(y.title) || path.split('/').pop()!, who: parsePeople(y.who),
    at: str(y.at), until: str(y.until), alert: str(y.alert), by: str(y.by), notes: trimEnd(str(y.notes)) || null, extra,
  };
}

export function serializeMessage(m: MessageFile): string {
  const out: Record<string, Yaml> = { title: m.title, who: m.who ? peopleOut(m.who) : null, at: m.at, until: m.until, ...(m.alert ? { alert: m.alert } : {}), by: m.by };
  for (const k of Object.keys(m.extra)) if (!(k in out)) out[k] = m.extra[k]!;
  if (m.notes) out.notes = multiline(m.notes);
  return dumpYaml(out);
}
