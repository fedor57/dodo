// Links of a goal to other Spaces (docs/storage-format.md, Goal files). A Space of one person may read the
// Spaces that person is a member of; no other Space reads another. Whoever sees the goal is that person,
// so what is read here is never shown to anyone who could not open it. Nothing is written to the other Space.
import { cached } from './archive.ts';
import { splitRef } from '../shared/ids.ts';
import type { Space } from './store.ts';

/** The only member of a Space; null when there are several. */
const soleMember = (s: Space): string | null => (s.data.space.members.length === 1 ? s.data.space.members[0]!.email : null);

/** Another Space that the goals of `s` may link to; null when there is none, or its person is not in it. */
export function reach(s: Space, id: string): Space | null {
  const me = soleMember(s), o = me ? s.others.find(x => x.id === id && x !== s) : undefined;
  return o?.roleOf(me) ? o : null;
}

/** Where a link leads: the Space, the path in it, and what comes before a path of that Space in a link. */
export interface Target { s: Space; path: string; pre: string }
export function follow(s: Space, ref: string): Target | null {
  const { space, path } = splitRef(ref);
  if (!space || space === s.id) return { s, path, pre: '' };
  const o = reach(s, space);
  return o && { s: o, path, pre: `${space}:` };
}

/** The version of everything a goal's history is read from. */
export function readVersion(s: Space): string {
  const cross = [...s.data.goals.values()].some(g => g.links.some(l => splitRef(l).space) || g.items.some(i => !!i.task && !!splitRef(i.task).space));
  return [s.version, ...(cross ? s.others.filter(o => reach(s, o.id)).map(o => `${o.id}:${o.version}`) : [])].join(' ');
}

const STAMP = String.raw`["']?(\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?)["']?`;
const DONE = new RegExp(`^\\+done: ${STAMP}`), TICK = new RegExp(`^\\+\\s+${STAMP}: ${STAMP}`), LINE = /^\+\s*-\s+["']?(\S+) .*?\bdone ([\d:-]+)/;
const nameOf = (p: string): string => p.slice(p.lastIndexOf('/') + 1);

/** Who completed what in a Space since a day, from its git history: the first commit that wrote the time.
 * A task is found by its file name and that time, so a rename after it was done hides who it was. */
const doers = (o: Space, since: string): Promise<Map<string, string>> => cached(o, `doers:${since}`, async () => {
  const out = new Map<string, string>();
  const log = await o.git(['log', '-p', '-U0', '-M', '--no-color', '--no-ext-diff', `--since=${since}T00:00:00`, '--format=%x1e%ae%x1f%b%x1f', '--', 'inbox', 'projects', 'archive', 'plan']).catch(() => '');
  for (const entry of log.split('\x1e').slice(1)) {
    const [author = '', body = '', diff = ''] = entry.split('\x1f');
    const email = (/^Co-authored-by: .*<(.+)>$/m.exec(body)?.[1] ?? author).toLowerCase(); // the bot commits for a person
    let file = '';
    for (const l of diff.split('\n')) {
      if (l.startsWith('+++ ')) { file = l.replace(/^\+\+\+ (b\/)?/, '').replace(/\.yaml$/, ''); continue; }
      const line = file.startsWith('plan/') ? LINE.exec(l) : null;
      const at = line ? null : DONE.exec(l)?.[1] ?? TICK.exec(l)?.[2];
      if (line) out.set(`${file} ${line[1]} ${line[2]}`, email); // newest first: the earliest commit stays
      else if (at) out.set(`${nameOf(file)} ${at}`, email);
    }
  }
  return out;
});

/** The name of who did something in another Space, unless it was the person of `s`. what: a task's path, or
 * "plan/<period> <words>"; at: the time as written. */
export async function doneBy(s: Space, o: Space, since: string, what: string, at: string): Promise<string | null> {
  const email = (await doers(o, since)).get(`${what.startsWith('plan/') ? what : nameOf(what)} ${at}`);
  if (!email || email === soleMember(s)?.toLowerCase()) return null;
  return o.data.space.members.find(m => m.email.toLowerCase() === email)?.name ?? null;
}
