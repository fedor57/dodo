// Quick-add parser: "Call mom tomorrow 10:00 #Home /Calls p1 {fri}".
// Shared by the browser UI and the Node server.
import { findDue, parseDue } from './dates.ts';
import type { Due } from './types.ts';

export interface QuickAddSection { key: string; name: string; id?: string }
export interface QuickAddProject { key: string; name: string; sections?: QuickAddSection[]; [k: string]: unknown }
export type TokenType = 'deadline' | 'project' | 'section' | 'priority' | 'date';
export interface Token { start: number; end: number; type: TokenType }
export interface QuickAdd<P extends QuickAddProject = QuickAddProject> {
  title: string;
  due: Due | null;
  deadline: string | null;
  priority: number | null;
  project: P | null;
  section: NonNullable<P['sections']>[number] | null;
  tokens: Token[];
}

// projects: [{key, name, sections?: [{key, name}]}]. Returns
// {title, due, deadline, priority, project, section, tokens: [{start, end, type}]}.
// skip: token types to leave as plain text (e.g. after the user cleared that chip).
export function parseQuickAdd<P extends QuickAddProject>(text: string, { projects = [], today = new Date(), skip = [] }: { projects?: P[]; today?: Date; skip?: TokenType[] } = {}): QuickAdd<P> {
  const tokens: Token[] = [];
  const taken = (s: number, e: number): boolean => tokens.some(t => s < t.end && e > t.start);
  const on = (type: TokenType): boolean => !skip.includes(type);
  const out: QuickAdd<P> = { title: '', due: null, deadline: null, priority: null, project: null, section: null, tokens: [] };

  // {deadline}
  for (const m of on('deadline') ? text.matchAll(/\{([^}]+)\}/g) : []) {
    const d = parseDue(m[1]!, today);
    if (d && !d.recurring && !out.deadline) {
      out.deadline = d.date.slice(0, 10);
      tokens.push({ start: m.index, end: m.index + m[0].length, type: 'deadline' });
    }
  }

  // #Project (longest matching name wins, names may contain spaces)
  const names = projects.map(p => ({ p, n: p.name.toLowerCase() })).sort((a, b) => b.n.length - a.n.length);
  for (const m of on('project') ? text.matchAll(/(?<=^|\s)#/g) : []) {
    const rest = text.slice(m.index + 1).toLowerCase();
    const hit = names.find(({ n }) => rest.startsWith(n) && /^($|[\s,])/.test(rest.slice(n.length)));
    if (hit && !out.project && !taken(m.index, m.index + 1 + hit.n.length)) {
      out.project = hit.p;
      tokens.push({ start: m.index, end: m.index + 1 + hit.n.length, type: 'project' });
    }
  }

  // /Section (within the chosen project, or any project if unique)
  for (const m of on('section') ? text.matchAll(/(?<=^|\s)\//g) : []) {
    const rest = text.slice(m.index + 1).toLowerCase();
    const pool = (out.project ? [out.project] : projects).flatMap(p => (p.sections || []).map(s => ({ s: s as NonNullable<P['sections']>[number], p })));
    const hit = pool.sort((a, b) => b.s.name.length - a.s.name.length)
      .find(({ s }) => rest.startsWith(s.name.toLowerCase()) && /^($|[\s,])/.test(rest.slice(s.name.length)));
    if (hit && !out.section && !taken(m.index, m.index + 1 + hit.s.name.length)) {
      out.section = hit.s;
      if (!out.project) out.project = hit.p;
      tokens.push({ start: m.index, end: m.index + 1 + hit.s.name.length, type: 'section' });
    }
  }

  // p1..p4
  for (const m of on('priority') ? text.matchAll(/(?<=^|\s)[pр]([1-4])(?=$|\s)/giu) : []) {
    if (out.priority || taken(m.index, m.index + m[0].length)) continue;
    out.priority = +m[1]!;
    tokens.push({ start: m.index, end: m.index + m[0].length, type: 'priority' });
  }

  // Date: blank out already-taken ranges so they aren't parsed as dates.
  let masked = text;
  for (const t of tokens) masked = masked.slice(0, t.start) + ' '.repeat(t.end - t.start) + masked.slice(t.end);
  const d = on('date') && findDue(masked, today);
  if (d) {
    let end = d.end;
    while (end > d.start && /\s/.test(text[end - 1]!)) end--;
    out.due = d.due;
    tokens.push({ start: d.start, end, type: 'date' });
  }

  tokens.sort((a, b) => a.start - b.start);
  let title = '';
  let pos = 0;
  for (const t of tokens) { title += text.slice(pos, t.start); pos = t.end; }
  title += text.slice(pos);
  out.title = title.replace(/\s{2,}/g, ' ').trim();
  out.tokens = tokens;
  return out;
}
