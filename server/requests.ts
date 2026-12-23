// Requests to the secretary (GitHub issues in a Space repo): who wrote what, and whose turn it is.
//
// Everything the bot posts ends with a marker the server writes itself:
//   <!-- dodo {"as":"person","email":"..."} -->                       for a person (capture box, replies in the app)
//   <!-- dodo {"as":"secretary","email":"...","client":"Claude Code"} -->  for an agent acting for that person
// Markers typed by users are removed before posting, so the last marker of a bot post is always ours.
// Posts by GitHub users are matched to members by `githubLogin` in space.yaml.
import { ISSUE_LABELS } from '../shared/types.ts';
import { fail } from './errors.ts';
import type { IsoTime, IssueLabel, IssueState, Message, MessageAuthor, Next, Role } from '../shared/types.ts';
import type { SpaceMember } from './types.ts';

const MARKER = /<!--\s*dodo\b[\s\S]*?-->/g;
const TRAILING = /\n*(?:---\n)?(?:[^\n]*\n)?<!-- dodo (\{[^\n]*?\}) -->\s*$/;
const OLD_FOOTER = /\n*---\nFrom: (.*?) <([^>\s]+)> via dodo[^\n]*\s*$/; // capture box before markers

/** Who a post is written for: the signed-in person, and the agent client when it is one. */
export interface Author { email: string; name: string; client?: string | null }

/** A raw post of an issue thread, as github.ts reads it. */
export interface Post {
  login: string | undefined;
  type?: string | undefined;
  body: string;
  at: IsoTime;
  url: string;
}

/** What attribute() needs of a Space: its members. */
export interface WithMembers { data: { space: { members: SpaceMember[] } } }

/** The marker the bot writes; parsed from a post, so every field is checked before use. */
interface Meta { as?: unknown; email?: unknown; client?: unknown }

export const stripMarkers = (text: unknown): string => String(text).replace(MARKER, '');

const marker = (o: Record<string, string>): string => `<!-- dodo ${JSON.stringify(o)} -->`;
export function personFooter(user: Author): string {
  return `\n\n---\nFrom: ${user.name} via dodo\n${marker({ as: 'person', email: user.email })}`;
}
export function secretaryFooter(user: Author): string {
  const client = user.client || 'an agent';
  return `\n\n---\n*Secretary (${client}, for ${user.name}) via dodo*\n${marker({ as: 'secretary', email: user.email, client })}`;
}
// Agents (API or OAuth tokens) speak as the secretary; people in the browser speak as themselves.
export const footerFor = (user: Author): string => (user.client ? secretaryFooter(user) : personFooter(user));

export const isIssueLabel = (s: unknown): s is IssueLabel => ISSUE_LABELS.some(x => x === s);
/** A state label a client sent, checked (400 otherwise). */
export const issueLabel = (s: unknown): IssueLabel => (isIssueLabel(s) ? s : fail(400, `state must be one of ${ISSUE_LABELS.join(', ')}`));

/** Links to GitHub: a repo's issue, or any page of the repo (`commit/<sha>`, `blob/HEAD/<path>`). */
export const repoUrl = (repo: string, page: string): string => `https://github.com/${repo}/${page}`;
export const issueUrl = (repo: string, n: number): string => repoUrl(repo, `issues/${n}`);

const WRITERS: Role[] = ['owner', 'editor'];

// A raw post {login, type, body, at, url} -> a message with its author resolved.
export function attribute(space: WithMembers, post: Post, bot: string): Message {
  const members = space.data.space.members;
  const byEmail = (email: unknown) => members.find(m => m.email?.toLowerCase() === String(email).toLowerCase());
  const who = (m: SpaceMember | undefined, extra: MessageAuthor = {}): MessageAuthor => (m ? { name: m.name || m.email, email: m.email, role: m.role, ...extra } : { ...extra });
  let body = post.body.replace(/\r\n/g, '\n');
  let msg: Omit<Message, 'at' | 'url' | 'text'>;
  if (post.login === bot) {
    const t = TRAILING.exec(body);
    const o = OLD_FOOTER.exec(body);
    let meta: Meta | null = null;
    if (t) { try { meta = JSON.parse(t[1]) as Meta; } catch { /* not ours */ } }
    if (t && meta?.email) {
      body = body.slice(0, t.index);
      const m = byEmail(meta.email);
      msg = meta.as === 'secretary'
        ? { as: 'secretary', from: who(m, { email: meta.email as string, client: meta.client as string | undefined }), trusted: true, verified: true }
        : { as: 'person', from: who(m, { email: meta.email as string }), trusted: !!m && WRITERS.includes(m.role), verified: true };
    } else if (o) {
      body = body.slice(0, o.index);
      const m = byEmail(o[2]);
      msg = { as: 'person', from: who(m, { name: o[1], email: o[2] }), trusted: !!m && WRITERS.includes(m.role), verified: true };
    } else msg = { as: 'bot', from: { login: post.login }, trusted: false, verified: true };
  } else {
    const m = members.find(m => m.githubLogin && m.githubLogin.toLowerCase() === String(post.login).toLowerCase());
    msg = { as: 'person', from: who(m, { login: post.login }), trusted: !!m && WRITERS.includes(m.role), verified: !!m };
  }
  return { ...msg, at: post.at, url: post.url, text: body.trim() };
}

/** Whose request it is: the member who wrote its first post (their email, lower case), or null. */
export function requesterOf(space: WithMembers, first: Post, bot: string): string | null {
  const m = attribute(space, first, bot);
  return m.as === 'person' && m.verified && m.from.role ? m.from.email?.toLowerCase() ?? null : null;
}

// Whose turn: "secretary" (something to process or an answer to read), "you" (waits for a person), "none".
export function nextFor(state: IssueState, messages: Message[]): Next {
  if (state === 'closed') return 'none';
  if (state !== 'needs-you') return 'secretary';
  const last = [...messages].reverse().find(m => m.as !== 'bot');
  return last && last.as === 'person' && last.trusted ? 'secretary' : 'you';
}

// The Space's own rules for agents: the "Space-specific conventions" (and "Secretary") sections of AGENTS.md.
export function spaceConventions(agentsMd: string | null | undefined): string | null {
  if (!agentsMd) return null;
  const parts = agentsMd.split(/^(?=## )/m).filter(p => /^## (Space-specific conventions|Secretary)\b/i.test(p));
  const text = parts.join('\n').trim();
  return text && !/^## Space-specific conventions\s*\(Owners: add your own here[^)]*\)\s*$/i.test(text) ? text : null;
}
