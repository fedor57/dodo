// Ids of the API. Tasks and projects are repo paths; a section is "<project path>#<section name>"; a
// link of a goal to another Space is "<space>:<path>" (docs/storage-format.md, Goal files).

const CROSS = /^([^\s:/[\]|]+):((?:inbox|projects|archive|goals|sources)(?:\/.+)?)$/;
/** A link's Space (null: the one it is written in) and the path in it. */
export function splitRef(ref: string): { space: string | null; path: string } {
  const m = CROSS.exec(ref);
  return m ? { space: m[1]!, path: m[2]! } : { space: null, path: ref };
}
/** The link to a path of `space`, as written in the Space `from`. */
export const refTo = (from: string, space: string, path: string): string => (from === space ? path : `${space}:${path}`);

export const secId = (project: string, name: string): string => `${project}#${name}`;

/** The project and section name of a section id, or null when it is not one. */
export function splitSecId(id: string): { project: string; name: string } | null {
  const i = id.indexOf('#');
  return i < 0 ? null : { project: id.slice(0, i), name: id.slice(i + 1) };
}
