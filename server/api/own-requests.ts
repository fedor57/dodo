// A person's requests to the secretary are private: in dodo they and their assistant see and change
// only the requests they wrote, also in a Space they share. (The issues are in the Space's GitHub
// repo: who can open that repo sees them there.)
import { fail } from '../errors.ts';
import { access } from '../identity.ts';
import { requesterOf } from '../requests.ts';
import type { IssueItem, IssueRepo } from '../github.ts';
import type { Space } from '../store.ts';
import type { User } from '../types.ts';

/** A Space with a GitHub repo that the server can reach. */
export type RequestSpace = Space & { repo: string; issues: IssueRepo };
export const hasRequests = (s: Space): s is RequestSpace => !!s.repo && !!s.issues;

export const issueNo = (n: unknown): number => (/^\d+$/.test(String(n)) && Number(n) > 0 ? Number(n) : fail(400, 'bad issue number'));

/** A Space the user sees, for its requests. */
export function requestSpace(user: User, id: unknown, write = false): RequestSpace {
  const s = access(user, id, write);
  if (!s.repo) fail(400, `Space ${s.id} has no GitHub repo, so it has no requests`);
  return hasRequests(s) ? s : fail(503, 'GitHub is not configured on the server');
}

/** One of the user's own requests; someone else's is "not found", like one that does not exist. */
export async function ownRequest(user: User, spaceId: unknown, number: unknown, write = false): Promise<{ s: RequestSpace; n: number }> {
  const s = requestSpace(user, spaceId, write), n = issueNo(number);
  const [first, bot] = await Promise.all([s.issues.firstPost(n), s.issues.botIdentity()]);
  return requesterOf(s, first, bot) === user.email.toLowerCase() ? { s, n } : fail(404, `No request #${n} of yours in ${s.id}`);
}

/** The user's own ones of a list. */
export async function ownOf(user: User, s: RequestSpace, list: Promise<IssueItem[]>): Promise<IssueItem[]> {
  const [items, bot] = await Promise.all([list, s.issues.botIdentity()]);
  return items.filter(i => requesterOf(s, i.post, bot) === user.email.toLowerCase());
}
