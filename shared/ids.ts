// Ids of the API. Tasks and projects are repo paths; a section is "<project path>#<section name>".

export const secId = (project: string, name: string): string => `${project}#${name}`;

/** The project and section name of a section id, or null when it is not one. */
export function splitSecId(id: string): { project: string; name: string } | null {
  const i = id.indexOf('#');
  return i < 0 ? null : { project: id.slice(0, i), name: id.slice(i + 1) };
}
