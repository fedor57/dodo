// Boards (docs/storage-format.md, Boards): which boards a person has, and which Spaces a board
// shows. A board names its Spaces (pull); a Space does not know which boards show it. Shared by
// the web app (the Spaces the person can see) and the wall board (the server's Spaces).
import type { BoardDef } from './types.ts';

/** What resolving needs of a Space. */
export interface BoardSpace {
  id: string;
  members: { email: string }[];
  boards: BoardDef[];
  boardList: string[];
}

/** The board of a person without a primary Space: every Space they can see. */
export const ALL_BOARD: BoardDef = { space: '', name: '', title: 'My board', view: 'personal', spaces: 'all' };

export const boardKey = (b: BoardDef): string => (b.space ? `${b.space}/${b.name}` : '');
const shared = (s: BoardSpace): boolean => s.members.length > 1;

/** A board by reference: "space/name", "space" (its first board), or "name" in the Space `from`. */
export function findBoard(spaces: BoardSpace[], ref: string, from?: string): BoardDef | undefined {
  const i = ref.indexOf('/');
  const [sid, name] = i >= 0 ? [ref.slice(0, i), ref.slice(i + 1)] : from !== undefined ? [from, ref] : [ref, ''];
  const s = spaces.find(x => x.id === sid);
  return name ? s?.boards.find(b => b.name === name) : s?.boards[0];
}

/** The Spaces a board shows (ids), its own first, of those given (the ones the viewer can see). */
export function boardSpaceIds(b: BoardDef, spaces: BoardSpace[]): string[] {
  if (b.spaces === 'all') return spaces.map(s => s.id);
  return b.spaces.filter(id => spaces.some(s => s.id === id));
}

/** A person's primary Space: the one they are the only member of. */
export function primarySpace(email: string, spaces: BoardSpace[]): BoardSpace | undefined {
  const me = email.toLowerCase();
  return spaces.find(s => s.members.length === 1 && s.members[0]!.email.toLowerCase() === me);
}

/** Is the Space shown on a family board of another Space (a child's study Space on the family's)? */
export const shownElsewhere = (id: string, spaces: BoardSpace[]): boolean =>
  spaces.some(s => s.id !== id && s.boards.some(b => b.view === 'family' && Array.isArray(b.spaces) && b.spaces.includes(id)));

/** The Spaces a Space's family board brings together (its Plan, its week): its own first. */
export function familyIds(id: string, spaces: BoardSpace[]): string[] {
  const b = spaces.find(s => s.id === id)?.boards.find(x => x.view === 'family');
  return b ? boardSpaceIds(b, spaces) : [id];
}

/** The boards in a person's sidebar, the first their default: the list in their primary Space
 * (`boards` in its space.yaml), or else their own board and each family board they can see. */
export function boardsFor(email: string, spaces: BoardSpace[]): BoardDef[] {
  const home = primarySpace(email, spaces);
  const listed = (home?.boardList ?? []).map(r => findBoard(spaces, r, home!.id)).filter((b): b is BoardDef => !!b);
  const out = listed.length ? listed : [
    home?.boards[0] ?? ALL_BOARD,
    ...spaces.filter(s => s !== home && shared(s) && !shownElsewhere(s.id, spaces)).flatMap(s => s.boards.slice(0, 1)),
  ];
  return out.filter((b, i) => out.findIndex(x => boardKey(x) === boardKey(b)) === i);
}

/** A Space's boards as the app sends them: its files, or a built-in one when it has none. A
 * shared Space's board is a family board of itself; a personal Space's shows everything. */
export function boardDefs(space: string, name: string, isShared: boolean,
  files: { name: string; title: string | null; view: BoardDef['view'] | null; spaces: string[] | 'all' | null }[]): BoardDef[] {
  const def = (n: string, title: string | null, view: BoardDef['view'] | null, sp: string[] | 'all' | null): BoardDef => {
    const v = view ?? (isShared ? 'family' : 'personal');
    const list = sp ?? (v === 'family' ? [space] : 'all');
    return {
      space, name: n, title: title ?? (v === 'family' ? name : 'My board'), view: v,
      spaces: list === 'all' ? 'all' : [space, ...list.filter(x => x !== space)],
    };
  };
  return files.length ? files.map(f => def(f.name, f.title, f.view, f.spaces)) : [def('board', null, null, null)];
}
