// File formats shared by the kinds of records (docs/storage-format.md): slugs, dates, comments,
// project.yaml, space.yaml and [[links]]. Each kind of record has its own module in kinds/; the
// YAML subset is in yaml.ts. Shared by the server and the scripts.
import { parseYaml, dumpYaml, isPlainObject } from './yaml.ts';
import { PERIOD_KINDS } from '../shared/rhythm.ts';
import type { Yaml, YamlMap, TaskComment, ProjectFile, SpaceFile, SpaceMember } from './types.ts';

export const basename = (p: string): string => p.slice(p.lastIndexOf('/') + 1);
export const str = (v: Yaml | undefined): string | null => (v === null || v === undefined || v === '' ? null : String(v));
// One name or a list of them -> [names]; a file writes one as a plain value, several as [A, B].
export const names = (v: Yaml | undefined): string[] => [...new Set((Array.isArray(v) ? v : v == null ? [] : [v]).map(x => String(x ?? '').trim()).filter(Boolean))];
export const oneOrList = (a: string[] | undefined): string | string[] | null => (!a?.length ? null : a.length === 1 ? a[0]! : a);
export const bad = (msg: string): never => { throw new Error(msg); };
export const trimEnd = (s: unknown): string => String(s ?? '').replace(/\s+$/, '');
export const multiline = (s: string): string => (s.includes('\n') ? s + '\n' : s);

// ---------- comments ----------
// A list of "<author>, <date time>: <text>" (tasks, plan files).
const COMMENT_HEAD = /^(.*?),?\s*(\d{4}-\d{2}-\d{2}(?: \d{1,2}:\d{2})?)$/;

export function parseComments(v: Yaml | undefined): TaskComment[] {
  if (!Array.isArray(v)) return [];
  return v.map(c => {
    if (isPlainObject(c) && Object.keys(c).length === 1) {
      const [head, text] = Object.entries(c)[0]!;
      const m = COMMENT_HEAD.exec(head.trim());
      return { author: m ? m[1]!.trim() : head.trim(), at: m ? normStamp(m[2]) ?? '' : '', text: trimEnd(text) };
    }
    return { author: '', at: '', text: trimEnd(c) };
  });
}

export const commentsOut = (list: TaskComment[]): Yaml[] =>
  list.map(c => ({ [[c.author, c.at].filter(Boolean).join(', ') || '?']: multiline(c.text) }));

// ---------- slugs ----------
const CYR: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n',
  о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y',
  ь: '', э: 'e', ю: 'yu', я: 'ya',
};

export function slugify(title: string | null | undefined, fallback = 'task'): string {
  let s = [...String(title || '').toLowerCase()].map(c => CYR[c] ?? c).join('');
  s = s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  s = s.replace(/[\s_/-]+/gu, '-').replace(/[^\p{L}\p{N}-]/gu, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (s.length > 60) {
    const cut = s.slice(0, 60);
    s = s[60] === '-' || !cut.includes('-') ? cut : cut.slice(0, cut.lastIndexOf('-'));
    s = s.replace(/-+$/, '');
  }
  if (!s) s = fallback;
  if (s === 'readme' || s === 'index' || (s === 'project' && fallback === 'task')) s += '-1'; // README.md, project.yaml
  return s;
}

// First free name in a folder: base, base-2, base-3, ... (taken(name) checks files and folders).
export function uniqueSlug(base: string, taken: (name: string) => boolean): string {
  if (!taken(base)) return base;
  for (let i = 2; ; i++) if (!taken(`${base}-${i}`)) return `${base}-${i}`;
}

// ---------- dates ----------
// In files: "2026-09-25" or "2026-09-25 10:00", local to the Space. In memory a due date with a
// time uses "T" (what the date library and the API use).
const STAMP_RE = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/;

// "YYYY-MM-DD HH:MM" in a timezone.
export function localStamp(tz: string, date: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date).replace(',', '');
  } catch { return date.toISOString().slice(0, 16).replace('T', ' '); }
}

const isoOf = (s: string): string => new Date(s.trim().replace(' ', 'T').replace(/\s+(?=[Z+-])/, '')).toISOString().replace(/\.\d{3}Z$/, 'Z');

// A date or stamp as written in a file -> "YYYY-MM-DD" / "YYYY-MM-DD HH:MM" (local). ISO
// values with a zone are converted to the Space's local time. null when it is not a date.
export function normStamp(v: unknown, tz = 'UTC'): string | null {
  const s = String(v ?? '').trim();
  const m = STAMP_RE.exec(s);
  if (!m) return null;
  if (m[4]) return localStamp(tz, new Date(isoOf(s)));
  return m[2] ? `${m[1]} ${m[2].padStart(2, '0')}:${m[3]}` : m[1]!;
}

// Local stamp (or date = local midnight) -> ISO UTC "2026-11-27T17:00:00Z".
export function stampToIso(stamp: unknown, tz = 'UTC'): string | null {
  const s = String(stamp ?? '').trim();
  const m = STAMP_RE.exec(s);
  if (!m) return null;
  if (m[4]) return isoOf(s);
  const d = m[1]!;
  const wall = Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), +(m[2] || 0), +(m[3] || 0));
  let t = wall;
  for (let k = 0; k < 2; k++) { // shift by the zone's offset at the guessed instant
    const asUtc = Date.parse(localStamp(tz, new Date(t)).replace(' ', 'T') + ':00Z');
    t = wall - (asUtc - t);
  }
  return new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// ---------- projects ----------
export const PROJECT_KEYS = ['title', 'color', 'favorite', 'collapsed', 'sections', 'collapsed_sections', 'order', 'deleted'];

// path: folder path ("projects/personal/health" or "inbox"); text: its project.yaml (or '');
// readme: README.md next to it (the description, or '').
export function parseProject(text: string | null, path: string, readme = '', tz = 'UTC'): ProjectFile {
  const y = parseYaml(text || '');
  const extra: YamlMap = {};
  for (const [k, v] of Object.entries(y)) if (!PROJECT_KEYS.includes(k)) extra[k] = v;
  return {
    path,
    extra,
    title: str(y.title)?.trim() || (path === 'inbox' ? 'Inbox' : basename(path)),
    color: str(y.color) || 'charcoal',
    favorite: y.favorite === true,
    collapsed: y.collapsed === true,
    sections: Array.isArray(y.sections) ? y.sections.map(String) : [],
    collapsed_sections: Array.isArray(y.collapsed_sections) ? y.collapsed_sections.map(String) : [],
    order: Array.isArray(y.order) ? y.order.map(String) : [],
    deleted: y.deleted != null ? normStamp(y.deleted, tz) || String(y.deleted) : null,
    description: trimEnd(readme),
    _readme: readme || '',
  };
}

export function projectMeta(p: ProjectFile): { [key: string]: Yaml } {
  const m: { [key: string]: Yaml } = {};
  if (p.title !== (p.path === 'inbox' ? 'Inbox' : basename(p.path))) m.title = p.title;
  if (p.color && p.color !== 'charcoal') m.color = p.color;
  if (p.favorite) m.favorite = true;
  if (p.collapsed) m.collapsed = true;
  for (const k of ['sections', 'collapsed_sections', 'order'] as const) if (p[k]?.length) m[k] = p[k];
  if (p.deleted) m.deleted = p.deleted;
  for (const k of Object.keys(p.extra || {})) if (!(k in m)) m[k] = p.extra[k];
  return m;
}

export const serializeProject = (p: ProjectFile): string => dumpYaml(projectMeta(p));

// README.md for a project: the file as it was when the description did not change; null = none.
export function projectReadme(p: Pick<ProjectFile, '_readme' | 'description'>): string | null {
  if (trimEnd(p._readme) === (p.description || '')) return p._readme || null;
  return p.description ? p.description + '\n' : null;
}

// ---------- space.yaml ----------
const SPACE_KEYS = ['name', 'color', 'timezone', 'plan', 'goals', 'boards', 'slots', 'slots_weekend', 'members', 'order'];
const SLOT_RE = /^\d{1,2}:\d{2}-\d{1,2}:\d{2}$/;
// slot name -> "HH:MM-HH:MM"; entries that are not a time range are left out (and kept in the file
// only while dodo does not rewrite space.yaml).
const slotMap = (v: Yaml | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries(isPlainObject(v) ? v : {}).map(([k, x]) => [k, String(x ?? '').replace(/\s+/g, '')] as const).filter(([, x]) => SLOT_RE.test(x)));

export function parseSpace(text: string): SpaceFile {
  const s = parseYaml(text);
  return {
    name: String(s.name ?? ''), color: (s.color || 'charcoal') as string, timezone: (s.timezone || 'UTC') as string,
    plan: s.plan === 'week' ? 'week' : 'off',
    goals: PERIOD_KINDS.filter(k => k !== 'life' && Array.isArray(s.goals) && s.goals.includes(k)),
    boards: Array.isArray(s.boards) ? s.boards.map(x => String(x ?? '').trim()).filter(Boolean) : [],
    slots: slotMap(s.slots), slots_weekend: slotMap(s.slots_weekend),
    // Members are checked by scripts/validate.ts (schemas/space.schema.json), not here.
    members: Array.isArray(s.members) ? (s.members as unknown as SpaceMember[]) : [],
    order: Array.isArray(s.order) ? s.order.map(String) : [],
    extra: Object.fromEntries(Object.entries(s).filter(([k]) => !SPACE_KEYS.includes(k))),
  };
}

export function serializeSpace(s: SpaceFile): string {
  return dumpYaml({
    name: s.name, color: s.color, timezone: s.timezone,
    plan: s.plan === 'off' ? undefined : s.plan,
    goals: s.goals.length ? s.goals : undefined,
    boards: s.boards.length ? s.boards : undefined,
    slots: Object.keys(s.slots).length ? s.slots : undefined,
    slots_weekend: Object.keys(s.slots_weekend).length ? s.slots_weekend : undefined,
    members: (s.members || []).map(({ email, name, role, ...rest }) => ({ email, name, role, ...rest })),
    order: s.order?.length ? s.order : undefined, ...s.extra,
  });
}

// ---------- links ----------
export const LINK_RE = /\[\[([^\]|\n]+?)(\|[^\]\n]*)?\]\]/g;

// Point [[old]] and [[old/...]] at the new path.
export function rewriteLinks(text: string, oldPath: string, newPath: string): string {
  return text.replace(LINK_RE, (all: string, target: string, label = '') => {
    const t = target.trim();
    if (t === oldPath) return `[[${newPath}${label}]]`;
    if (t.startsWith(oldPath + '/')) return `[[${newPath}${t.slice(oldPath.length)}${label}]]`;
    return all;
  });
}
