// Model helpers shared by the server, scripts and UI: timestamps, colors, ordering, project tree.
import type { Project, Size } from './types.ts';

export const nowIso = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

/** A member named by `who`: their email or their name, either case-insensitive. */
export const isMemberNamed = (m: { email?: string; name?: string }, who: string): boolean =>
  m.email?.toLowerCase() === who.toLowerCase() || m.name?.toLowerCase() === who.toLowerCase();

// Project colors. Names are stable ids (they're stored in project READMEs and match common
// task-manager exports); the shades are dodo's own.
export const COLORS: Record<string, string> = {
  berry_red: '#b0305f', red: '#d0473b', orange: '#e8862a', yellow: '#e5b919', olive_green: '#9ba63c',
  lime_green: '#72b84c', green: '#3f8f2a', mint_green: '#4dbba6', teal: '#1f7a6c', sky_blue: '#3aa7d4',
  light_blue: '#8eb8e0', blue: '#3f7ae0', grape: '#6a3fb8', violet: '#9a3fbf', lavender: '#d993bd',
  magenta: '#cf4f8c', salmon: '#ee8b7f', charcoal: '#7a8087', grey: '#9aa1a8', taupe: '#bba48f',
};

// Task size (t-shirt size): how much work the whole thing is, judged by eye. Unlike `effort` (one
// go, in minutes) nothing counts or sorts by it; it is shown in project lists so a person can pick
// among itemized work. Files write S / M / L; longer spellings are read too.
export const SIZES = ['S', 'M', 'L'] as const;
const SIZE_WORDS: Record<string, Size> = { s: 'S', m: 'M', l: 'L', small: 'S', medium: 'M', large: 'L' };
/** `size:` as written -> S / M / L; null when it is not one (kept in the file, flagged by the validator). */
export const parseSize = (v: unknown): Size | null => SIZE_WORDS[String(v ?? '').trim().toLowerCase()] ?? null;

// Projects and sections: listed ones by their position (`order`), unlisted ones after them by name.
interface Ordered { order?: number | null; name?: string }
export const byOrder = (a: Ordered, b: Ordered): number => {
  const x = typeof a.order === 'number', y = typeof b.order === 'number';
  if (typeof a.order === 'number' && typeof b.order === 'number') return a.order - b.order;
  if (x !== y) return x ? -1 : 1;
  return String(a.name || '').localeCompare(String(b.name || ''));
};

// Tasks have no stored order. Effective priority = the higher of the task's priority and the
// urgency of its key date (deadline if set, otherwise due): overdue by up to 7 days, today or
// tomorrow = 1, in 2-3 days = 2, in 4-7 days = 3. A task overdue for more than a week lost its
// urgency. Within one level: by file name.
/** What ordering needs of a task (an API task, or anything shaped like one). */
export interface Rankable { id?: string; priority?: number; deadline?: string | null; due?: { date?: string } | null }
export function effectivePriority(t: Rankable, today: string): number {
  const key = t.deadline || t.due?.date?.slice(0, 10);
  let urgency = 4;
  if (key) {
    const days = Math.round((Date.parse(key) - Date.parse(today)) / 864e5);
    urgency = days < -7 ? 4 : days <= 1 ? 1 : days <= 3 ? 2 : days <= 7 ? 3 : 4;
  }
  return Math.min(t.priority || 4, urgency);
}

const fileName = (t: Rankable): string => String(t.id || '').slice(String(t.id || '').lastIndexOf('/') + 1);

export const byUrgency = (today: string) => (a: Rankable, b: Rankable): number => effectivePriority(a, today) - effectivePriority(b, today) || fileName(a).localeCompare(fileName(b));

// Flatten a project list into display order with depth: [{p, depth}].
export interface TreeItem<P> { p: P; depth: number; hasChildren: boolean }
export function projectTree<P extends Pick<Project, 'id' | 'parentId' | 'order' | 'name' | 'inbox'>>(projects: P[]): TreeItem<P>[] {
  const kids = new Map<string | null, P[]>();
  for (const p of projects) {
    const k = p.parentId && projects.some(x => x.id === p.parentId) ? p.parentId : null;
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k)!.push(p);
  }
  const out: TreeItem<P>[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const p of (kids.get(parent) || []).sort((a, b) => (b.inbox ? 1 : 0) - (a.inbox ? 1 : 0) || byOrder(a, b))) {
      out.push({ p, depth, hasChildren: kids.has(p.id) });
      walk(p.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}
