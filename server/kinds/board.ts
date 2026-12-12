// Boards: boards/<name>.yaml, one file each (docs/storage-format.md, Boards). A board names the
// Spaces it shows; the app only reads these files (a person or an agent writes them).
import { parseYaml } from '../yaml.ts';
import { str } from '../format.ts';
import type { BoardFile, YamlMap } from '../types.ts';

export const BOARDS = 'boards';
export const BOARD_KEYS = ['title', 'view', 'spaces'];

/** text: the file; name: its name without ".yaml". */
export function parseBoard(text: string, name: string): BoardFile {
  const y = parseYaml(text);
  const extra: YamlMap = {};
  for (const [k, v] of Object.entries(y)) if (!BOARD_KEYS.includes(k)) extra[k] = v;
  if (y.view != null && y.view !== 'family' && y.view !== 'personal') throw new Error('view: family or personal');
  const sp = y.spaces;
  if (sp != null && sp !== 'all' && !Array.isArray(sp)) throw new Error('spaces: a list of Space ids, or all');
  return {
    name, title: str(y.title)?.trim() || null, view: y.view === 'family' || y.view === 'personal' ? y.view : null,
    spaces: sp === 'all' ? 'all' : Array.isArray(sp) ? [...new Set(sp.map(x => String(x ?? '').trim()).filter(Boolean))] : null,
    extra,
  };
}
