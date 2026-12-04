// Announcements: short messages for the family ("Cutlets in the fridge"), one line each in
// announcements.yaml at the Space root (docs/items-and-plan.md §8). Not tasks: "done" means no
// longer relevant, and the line is removed (git keeps it).
import { parseYaml, dumpYaml } from '../yaml.ts';
import { parseAnnouncement, formatAnnouncement, fullStamp } from '../../shared/lines.ts';
import type { Announcement } from '../../shared/lines.ts';
import type { Yaml, YamlMap, AnnouncementsFile } from '../types.ts';

export const ANNOUNCEMENTS = 'announcements.yaml';

export function parseAnnouncements(text: string): AnnouncementsFile {
  const y = parseYaml(text);
  const extra: YamlMap = {};
  for (const [k, v] of Object.entries(y)) if (k !== 'announcements') extra[k] = v;
  const list = Array.isArray(y.announcements) ? y.announcements : y.announcements == null ? [] : [y.announcements];
  // "x: y" reads as a one-key map in YAML: put it back together
  const text1 = (v: Yaml): string => (v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1
    ? `${Object.keys(v)[0]}: ${String(Object.values(v)[0] ?? '')}`.trim() : String(v ?? ''));
  return { announcements: list.map(text1).filter(Boolean).map(parseAnnouncement), extra };
}

export const serializeAnnouncements = (f: AnnouncementsFile): string =>
  dumpYaml({ announcements: f.announcements.length ? f.announcements.map(formatAnnouncement) : null, ...f.extra }, 0, new Set(['announcements']));

/** How many days an announcement lasts without `until`: today and the next two, to the end of the day. */
export const DEFAULT_DAYS = 3;

/** The end of an announcement: its `until`, or the end of its DEFAULT_DAYS-th day; null = unknown
 * (no stamps: kept until removed). Local stamps "YYYY-MM-DD HH:MM"; today "YYYY-MM-DD". */
export function expiresAt(a: Announcement, today: string): string | null {
  if (a.until) { const u = fullStamp(a.until, today); return u.length > 10 ? u : `${u} 23:59`; }
  if (!a.at) return null;
  const posted = fullStamp(a.at, today).slice(0, 10);
  const last = new Date(Date.parse(posted) + (DEFAULT_DAYS - 1) * 864e5).toISOString().slice(0, 10);
  return `${last} 23:59`;
}
