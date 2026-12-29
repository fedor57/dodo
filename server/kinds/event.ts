// Calendar events: sources/calendar/<calendar>/<name>.yaml, written only by the calendar sync
// (server/calendar.ts). One file per event or recurring series; a moved occurrence of a series is
// its own file, and its original date is in the series' `except`. People may add a `name`; the
// sync keeps it, and any other key it does not write.
import { parseYaml, dumpYaml } from '../yaml.ts';
import { str, names } from '../format.ts';
import { parsePeople, peopleOut } from './task.ts';
import type { Yaml, YamlMap, EventFile } from '../types.ts';

export const EVENTS = 'sources/calendar';
/** Is a path (or what a link leads to) a calendar event? */
export const isEvent = (path: string): boolean => path.startsWith(`${EVENTS}/`);
export const EVENT_KEYS = ['id', 'title', 'name', 'who', 'start', 'end', 'repeat', 'except', 'location', 'url'];

/** text: the file; path: repo-relative without ".yaml" (sources/calendar/<calendar>/<name>). */
export function parseEvent(text: string, path: string): EventFile {
  const y = parseYaml(text);
  const extra: YamlMap = {};
  for (const [k, v] of Object.entries(y)) if (!EVENT_KEYS.includes(k)) extra[k] = v;
  const start = str(y.start);
  if (!start || !/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(start)) throw new Error('start must be YYYY-MM-DD or YYYY-MM-DD HH:MM');
  return {
    path, id: str(y.id) || path, calendar: path.split('/')[2] || '', title: str(y.title) || path.split('/').pop()!,
    name: str(y.name), who: parsePeople(y.who), start, end: str(y.end), repeat: str(y.repeat),
    except: names(y.except), location: str(y.location), url: str(y.url), extra,
  };
}

export function serializeEvent(e: EventFile): string {
  const out: Record<string, Yaml> = {
    id: e.id, title: e.title, name: e.name, who: e.who ? peopleOut(e.who) : null, start: e.start, end: e.end,
    repeat: e.repeat, except: e.except.length ? e.except : null, location: e.location, url: e.url, ...e.extra,
  };
  return dumpYaml(out);
}
