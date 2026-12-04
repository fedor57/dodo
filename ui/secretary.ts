// The Secretary view: the capture box, the open requests and the thread of one, replies.
import { S, enc, writable, multiSpace, spaceOf, rerender } from './core.ts';
import { api } from './api.ts';
import { esc, md } from './markup.ts';
import { toast } from './pickers.ts';
import { group } from './views.ts';
import type { Issue, IssueDetail, IssueState, Message } from '../shared/types.ts';

export function viewSecretary() {
  const targets = S.spaces.filter(s => s.repo && writable(s.id));
  let html = `<div class="view-head"><h1>Tell the secretary</h1></div>
    <div class="view-sub">Anything that isn't a ready task: notes, plans, a forwarded letter. It becomes a GitHub issue that the agent sorts out.</div>`;
  if (!S.github) html += `<div class="capture faint">GitHub isn't configured on the server (set <code>GITHUB_TOKEN</code> or a GitHub App), so the capture box is off.</div>`;
  else if (!targets.length) html += `<div class="capture faint">No Space has a GitHub repo configured.</div>`;
  else html += `<div class="capture"><textarea id="capture-text" placeholder="e.g. Pay the council tax next week, and remind me to book the dentist for the kids"></textarea>
    <div class="bar">${targets.length > 1 ? `<select class="plain" id="capture-space">${targets.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select>` : `<input type="hidden" id="capture-space" value="${targets[0].id}"><span class="muted">${esc(targets[0].name)}</span>`}
      <span class="grow"></span><button class="btn primary" data-action="capture">Send</button></div></div>`;
  const key = (i: Issue) => `${i.space}/${i.number}`;
  html += group('g:issues', 'Open requests', S.issues.length
    ? S.issues.map(i => `<div class="issue${S.thread?.key === key(i) ? ' open' : ''}" data-action="open-issue" data-key="${esc(key(i))}">${badge(i)}<span class="i-title">${esc(i.title)}</span>${multiSpace() ? `<span class="faint">${esc(spaceOf(i.space)?.name)}</span>` : ''}<a class="faint" href="${esc(i.url)}" target="_blank" rel="noopener" title="Open on GitHub">#${i.number}</a></div>${S.thread?.key === key(i) ? viewThread(i) : ''}`).join('')
    : '<div class="empty">Nothing waiting.</div>', { collapsible: false, action: `<button class="action" data-action="load-issues">Refresh</button>` });
  return html;
}

const STATE_LABEL: Record<IssueState, string> = { new: 'New', 'in-progress': 'In progress', 'needs-you': 'Needs you', open: 'Open', closed: 'Done' };
const badge = (i: Issue) => (i.answered ? '<span class="badge answered">Answered</span>' : `<span class="badge ${esc(i.state)}">${STATE_LABEL[i.state] || esc(i.state)}</span>`);

// The conversation of one request, and a reply box (posted by the bot, signed with your name).
function viewThread(i: Issue): string {
  const t = S.thread;
  if (!t) throw new Error('no open request');
  if (t.error) return `<div class="thread"><div class="faint">${esc(t.error)}</div></div>`;
  if (!t.data) return '<div class="thread"><div class="faint">Loading…</div></div>';
  const fmt = (at: string) => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const who = (m: Message) => m.as === 'secretary' ? 'Secretary' : esc(m.from.name || m.from.login || m.from.email || 'Someone') + (m.as === 'person' && !m.trusted ? ' <span class="faint">(not an editor)</span>' : '');
  const msgs = t.data.messages.map(m => `<div class="msg ${m.as}"><div class="msg-head"><b>${who(m)}</b> <span class="faint">${fmt(m.at)}</span></div><div class="msg-body">${md(m.text)}</div></div>`).join('');
  const tasks = t.data.tasks.length ? `<div class="faint msg-tasks">Tasks: ${t.data.tasks.map(x => `<a href="#/task/${enc(i.space)}/${x.id.split('/').map(enc).join('/')}">${esc(x.title)}</a>`).join(', ')}</div>` : '';
  const canReply = writable(i.space);
  return `<div class="thread">${msgs}${tasks}${canReply ? `<div class="capture reply"><textarea id="reply-text" placeholder="${i.next === 'you' ? 'Answer the secretary…' : 'Add to this request…'}"></textarea>
    <div class="bar"><span class="faint">Posted by dodo as you</span><span class="grow"></span><button class="btn primary" data-action="reply-issue" data-key="${esc(t.key)}">Reply</button></div></div>` : ''}</div>`;
}

export async function openIssue(key: string): Promise<void> {
  if (S.thread?.key === key) { S.thread = null; return rerender(); }
  S.thread = { key, data: null };
  rerender();
  await loadThread(key);
}

async function loadThread(key: string): Promise<void> {
  const [space, number] = [key.slice(0, key.lastIndexOf('/')), key.slice(key.lastIndexOf('/') + 1)];
  try {
    const data = await api<IssueDetail>('GET', `/api/issues/${encodeURIComponent(space)}/${number}`);
    if (S.thread?.key === key) { S.thread.data = data; rerender(); }
  } catch (e) { if (S.thread?.key === key) { S.thread.error = (e as Error).message; rerender(); } }
}

export async function replyIssue(key: string): Promise<void> {
  const el = document.getElementById('reply-text') as HTMLTextAreaElement | null;
  const text = el?.value.trim();
  if (!text) return;
  const [space, number] = [key.slice(0, key.lastIndexOf('/')), key.slice(key.lastIndexOf('/') + 1)];
  try {
    await api('POST', `/api/issues/${encodeURIComponent(space)}/${number}/comments`, { text });
    el!.value = ''; // text came from it
    toast('Reply sent: the secretary will pick it up');
    await Promise.all([loadThread(key), loadIssues()]);
  } catch (e) { toast((e as Error).message, { error: true }); }
}

// quiet: a background poll (no error toasts). The open thread reloads when its request changed.
export async function loadIssues({ quiet = false }: { quiet?: boolean } = {}): Promise<void> {
  if (!S.github) return;
  try {
    const before = S.thread && S.issues.find(i => `${i.space}/${i.number}` === S.thread?.key);
    S.issues = await api<Issue[]>('GET', '/api/issues');
    const after = S.thread && S.issues.find(i => `${i.space}/${i.number}` === S.thread?.key);
    rerender();
    if (before && after && S.thread && (before.updatedAt !== after.updatedAt || before.comments !== after.comments)) loadThread(S.thread.key);
  } catch (e) { if (!quiet) toast((e as Error).message, { error: true }); }
}

// The capture box is on the page whenever this runs (its Send button or ⌘Enter in it).
export async function sendCapture(): Promise<void> {
  const text = (document.getElementById('capture-text') as HTMLTextAreaElement).value.trim();
  const space = (document.getElementById('capture-space') as HTMLInputElement | HTMLSelectElement).value;
  if (!text) return;
  try {
    const issue = await api<Issue>('POST', '/api/capture', { space, text });
    (document.getElementById('capture-text') as HTMLTextAreaElement).value = '';
    S.issues = [{ comments: 0, ...issue }, ...S.issues.filter(i => !(i.space === issue.space && i.number === issue.number))];
    rerender();
    toast(`Sent as #${issue.number}`, { action: 'Open', onAction: () => window.open(issue.url, '_blank') });
  } catch (e) { toast((e as Error).message, { error: true }); }
}
