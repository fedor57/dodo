// HTML helpers: escaping, inline and block markdown, colors and priority marks.
import { COLORS } from '../shared/model.ts';
import { icon } from './icons.ts';
import type { Priority, Size } from '../shared/types.ts';

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);

const safeUrl = (u: string) => (/^(https?:|mailto:|tel:)/i.test(u) ? u : '#');

// Inline markdown: [text](url), bare URLs, **bold**, *italic*, `code`. Input is raw text.
export function mdInline(text: string, { links = true }: { links?: boolean } = {}): string {
  let s = esc(text);
  const stash: string[] = [];
  const keep = (html: string) => `\u0000${stash.push(html) - 1}\u0000`;
  s = s.replace(/`([^`]+)`/g, (_, c: string) => keep(`<code>${c}</code>`));
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t: string, u: string) => keep(links ? `<a href="${safeUrl(u)}" target="_blank" rel="noopener">${t}</a>` : `<u>${t}</u>`));
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, pre: string, u: string) => pre + keep(links ? `<a href="${u}" target="_blank" rel="noopener">${u.length > 60 ? u.slice(0, 57) + '…' : u}</a>` : u));
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>');
  // A stashed link may hold stashed code in its text.
  const restore = (x: string): string => x.replace(/\u0000(\d+)\u0000/g, (_, i: string) => restore(stash[Number(i)]));
  return restore(s);
}

// Block markdown (descriptions): paragraphs, "- " lists, line breaks.
export function md(text: string | null | undefined): string {
  return String(text || '').split(/\n{2,}/).map(block => {
    const lines = block.split('\n');
    if (lines.every(l => /^\s*[-*] /.test(l))) return '<ul>' + lines.map(l => `<li>${mdInline(l.replace(/^\s*[-*] /, ''))}</li>`).join('') + '</ul>';
    return `<p>${lines.map(l => mdInline(l)).join('<br>')}</p>`;
  }).join('');
}

// Plain first line of a description (for the task row).
export const firstLine = (text: string | null | undefined) => String(text || '').split('\n').find(l => l.trim())?.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') || '';

/** The mark of something done, where it only shows a state (not a button): a closed circle with a check. */
export const doneMark = (size = 16) => `<span class="done-mark" style="--size:${size}px" role="img" aria-label="Done">${icon.check(Math.round(size * .7))}</span>`;

// Only known color names or hex values ever reach a style attribute (colors come from repo files).
export const colorOf = (name: string | undefined): string => (name && Object.hasOwn(COLORS, name) ? COLORS[name] : undefined) || (/^#[0-9a-f]{3,8}$/i.test(name || '') ? name ?? '' : COLORS.charcoal);
export const hash = (color: string | undefined, size = 16) => `<span class="hash" style="color:${colorOf(color)};font-size:${size}px">#</span>`;
export const PRIORITY_NAMES: Record<Priority, string> = { 1: 'Priority 1', 2: 'Priority 2', 3: 'Priority 3', 4: 'Priority 4' };
// Task size: how much work the whole thing is, by eye (not a duration: that is effort).
export const SIZE_NAMES: Record<Size, string> = { S: 'small', M: 'medium', L: 'large' };
export const sizeBadge = (size: Size) => `<span class="chip size" title="${SIZE_NAMES[size]}">${size}</span>`;
export const priorityColor = (p: number) => `var(--p${p})`;
