// Requests to the secretary (GitHub issues in a Space repo): who wrote what, and whose turn it is.
//
// Everything the bot posts ends with a marker the server writes itself:
//   <!-- dodo {"as":"person","email":"..."} -->                       for a person (capture box, replies in the app)
//   <!-- dodo {"as":"secretary","email":"...","client":"Claude Code"} -->  for an agent acting for that person
// Markers typed by users are removed before posting, so the last marker of a bot post is always ours.
// Posts by GitHub users are matched to members by `githubLogin` in space.yaml.

const MARKER = /<!--\s*dodo\b[\s\S]*?-->/g;
const TRAILING = /\n*(?:---\n)?(?:[^\n]*\n)?<!-- dodo (\{[^\n]*?\}) -->\s*$/;
const OLD_FOOTER = /\n*---\nFrom: (.*?) <([^>\s]+)> via dodo[^\n]*\s*$/; // capture box before markers

export const stripMarkers = text => String(text).replace(MARKER, '');

const marker = o => `<!-- dodo ${JSON.stringify(o)} -->`;
export function personFooter(user) {
  return `\n\n---\nFrom: ${user.name} via dodo\n${marker({ as: 'person', email: user.email })}`;
}
export function secretaryFooter(user) {
  const client = user.client || 'an agent';
  return `\n\n---\n*Secretary (${client}, for ${user.name}) via dodo*\n${marker({ as: 'secretary', email: user.email, client })}`;
}
// Agents (API or OAuth tokens) speak as the secretary; people in the browser speak as themselves.
export const footerFor = user => (user.client ? secretaryFooter(user) : personFooter(user));

const WRITERS = ['owner', 'editor'];

// A raw post {login, type, body, at, url} -> a message with its author resolved.
export function attribute(space, post, bot) {
  const members = space.data.space.members;
  const byEmail = email => members.find(m => m.email?.toLowerCase() === String(email).toLowerCase());
  const who = (m, extra = {}) => (m ? { name: m.name || m.email, email: m.email, role: m.role, ...extra } : { ...extra });
  let body = post.body.replace(/\r\n/g, '\n');
  let msg;
  if (post.login === bot) {
    const t = TRAILING.exec(body);
    const o = OLD_FOOTER.exec(body);
    let meta = null;
    if (t) { try { meta = JSON.parse(t[1]); } catch { /* not ours */ } }
    if (meta?.email) {
      body = body.slice(0, t.index);
      const m = byEmail(meta.email);
      msg = meta.as === 'secretary'
        ? { as: 'secretary', from: who(m, { email: meta.email, client: meta.client }), trusted: true, verified: true }
        : { as: 'person', from: who(m, { email: meta.email }), trusted: !!m && WRITERS.includes(m.role), verified: true };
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

// Whose turn: "secretary" (something to process or an answer to read), "you" (waits for a person), "none".
export function nextFor(state, messages) {
  if (state === 'closed') return 'none';
  if (state !== 'needs-you') return 'secretary';
  const last = [...messages].reverse().find(m => m.as !== 'bot');
  return last && last.as === 'person' && last.trusted ? 'secretary' : 'you';
}

// The Space's own rules for agents: the "Space-specific conventions" (and "Secretary") sections of AGENTS.md.
export function spaceConventions(agentsMd) {
  if (!agentsMd) return null;
  const parts = agentsMd.split(/^(?=## )/m).filter(p => /^## (Space-specific conventions|Secretary)\b/i.test(p));
  const text = parts.join('\n').trim();
  return text && !/^## Space-specific conventions\s*\(Owners: add your own here[^)]*\)\s*$/i.test(text) ? text : null;
}
