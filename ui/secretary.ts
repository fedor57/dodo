// The Secretary view: the open requests, the last finished ones, and the thread of one with
// replies. New requests are written in the add dialog (quickadd-ui.ts).
import { S, enc, writable, multiSpace, spaceOf, rerender, afterRender } from './core.ts';
import { api } from './api.ts';
import { esc, md } from './markup.ts';
import { icon } from './icons.ts';
import { toast } from './pickers.ts';
import { group } from './views.ts';
import type { Issue, IssueDetail, IssueState, Message } from '../shared/types.ts';

export const issueKey = (i: { space: string; number: number }) => `${i.space}/${i.number}`;
/** The Spaces that can take a request: with a GitHub repo, and writable. */
export const requestSpaces = () => (S.github ? S.spaces.filter(s => s.repo && writable(s.id)) : []);

export function viewSecretary() {
  let html = '<div class="view-head"><h1>Secretary</h1></div>';
  if (!S.github) html += `<div class="capture faint">GitHub isn't configured on the server (set <code>GITHUB_TOKEN</code> or a GitHub App), so requests are off.</div>`;
  else if (!requestSpaces().length) html += `<div class="capture faint">No Space has a GitHub repo configured.</div>`;
  else html += `<button class="tell-btn" data-action="quick-add">${icon.plus(16)} Tell the secretary…</button>${S.assistant?.connected === false ? '<p class="ai-hint">Your requests wait until you ask your AI assistant to process them. <a href="#/settings/secretary">Connect your Claude</a>, and it starts by itself.</p>' : ''}`;
  html += group('g:issues', 'Open requests', S.issues.length ? S.issues.map(row).join('') : '<div class="empty">Nothing waiting.</div>',
    { collapsible: false, action: `<button class="action" data-action="load-issues">Refresh</button>` });
  if (S.done.length) html += group('g:done', 'Recently done', S.done.map(row).join(''), { collapsible: false });
  return html;
}

// A finished one is a single line (.brief cuts its title); a click opens its thread.
function row(i: Issue): string {
  const key = issueKey(i), open = S.thread?.key === key;
  return `<div class="issue${open ? ' open' : ''}${i.next === 'none' ? ' brief' : ''}" data-action="open-issue" data-key="${esc(key)}">${badge(i)}<span class="i-title">${esc(i.title)}</span>${multiSpace() ? `<span class="faint">${esc(spaceOf(i.space)?.name)}</span>` : ''}<a class="faint" href="${esc(i.url)}" target="_blank" rel="noopener" title="Open on GitHub">#${i.number}</a>
    ${assistantLine(i)}</div>${open ? viewThread(i) : ''}`;
}

// Links to this app open here, not in a new tab.
const appLinks = (html: string) => html.replaceAll(`href="${esc(location.origin)}/#`, 'href="#').replace(/(href="#[^"]*") target="_blank" rel="noopener"/g, '$1');

const STATE_LABEL: Record<IssueState, string> = { new: 'New', 'in-progress': 'In progress', 'needs-you': 'Needs you', open: 'Open', closed: 'Done' };
const badge = (i: Issue) => (i.answered ? '<span class="badge answered">Answered</span>' : `<span class="badge ${esc(i.state)}">${STATE_LABEL[i.state] || esc(i.state)}</span>`);

/** How a request is doing, in a few words (the add dialog). */
export const shortStatus = (i: Issue): string =>
  i.next === 'none' ? 'Done' : i.next === 'you' ? 'Needs you' : i.assistant?.status === 'failed' ? 'Claude could not start' : i.assistant?.status === 'late' ? 'Not finished yet' : i.assistant?.step || (S.assistant?.connected === false ? 'Waiting for your assistant' : 'With the secretary');

// What the user's assistant is doing about a request, with its session.
function assistantLine(i: Issue): string {
  if (i.next !== 'secretary') return '';
  const a = i.assistant;
  const open = a?.url ? ` · <a href="${esc(a.url)}" target="_blank" rel="noopener">Open</a>` : '';
  const wake = (label: string) => ` · <button class="link" data-action="wake-assistant" data-key="${esc(issueKey(i))}">${label}</button>`;
  const text = !a ? (S.assistant?.connected ? 'Waiting' + wake('Start Claude') : '')
    : a.status === 'queued' ? 'Claude starts in a moment'
    : a.status === 'working' ? `<span class="step${a.step && !a.thinking ? '' : ' thinking'}">${esc(a.step || 'Claude is starting')}</span>${a.since ? ` · <span data-since="${esc(a.since)}">${elapsed(a.since)}</span>` : ''}${open}`
    : a.status === 'late' ? 'Claude has not finished this' + open + wake('Start again')
    : esc(a.error) + wake('Try again');
  return `<div class="i-status${a?.status === 'failed' ? ' failed' : ''}" data-status="${esc(issueKey(i))}">${text}</div>`;
}
const elapsed = (since: string) => { const s = Math.max(0, Math.round((Date.now() - Date.parse(since)) / 1000)); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; };
/** Every second: the running times on the page. */
export function tickElapsed(): void { document.querySelectorAll<HTMLElement>('[data-since]').forEach(el => { el.textContent = elapsed(el.dataset.since!); }); }

// The conversation of one request, and a reply box (posted by the bot, signed with your name).
function viewThread(i: Issue): string {
  const t = S.thread;
  if (!t) throw new Error('no open request');
  if (t.error) return `<div class="thread"><div class="faint">${esc(t.error)}</div></div>`;
  if (!t.data) return '<div class="thread"><div class="faint">Loading…</div></div>';
  const fmt = (at: string) => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const who = (m: Message) => m.as === 'secretary' ? 'Secretary' : esc(m.from.name || m.from.login || m.from.email || 'Someone') + (m.as === 'person' && !m.trusted ? ' <span class="faint">(for information)</span>' : '');
  const msgs = t.data.messages.map(m => `<div class="msg ${m.as}"><div class="msg-head"><b>${who(m)}</b> <span class="faint">${fmt(m.at)}</span></div><div class="msg-body">${appLinks(md(m.text))}</div></div>`).join('');
  const tasks = t.data.tasks.length ? `<div class="faint msg-tasks">Tasks: ${t.data.tasks.map(x => `<a href="#/task/${enc(i.space)}/${x.id.split('/').map(enc).join('/')}">${esc(x.title)}</a>`).join(', ')}</div>` : '';
  const canReply = writable(i.space);
  return `<div class="thread">${msgs}${tasks}${canReply ? `<div class="capture reply"><textarea id="reply-text" placeholder="${i.next === 'you' ? 'Answer the secretary…' : i.next === 'none' ? 'Something wrong or missing? Reply, and the secretary continues…' : 'Add to this request…'}"></textarea>
    <div class="bar"><span class="faint">Posted by dodo as you</span><span class="grow"></span><button class="btn primary" data-action="reply-issue" data-key="${esc(t.key)}">Reply</button></div></div>` : ''}</div>`;
}

/** Open a request by link, unless it is open. */
export function showIssue(key: string): void { if (S.thread?.key !== key) void openIssue(key); }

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

// Each send has a key, and a text that failed keeps its key for the next try: when the first one did
// arrive after all (only the answer was lost), the server answers with it and nothing is sent twice.
const failedKeys = new Map<string, string>();
async function sendOnce<T>(url: string, body: { text: string; space?: string }): Promise<T> {
  const id = JSON.stringify([url, body]);
  const key = failedKeys.get(id) || crypto.randomUUID();
  failedKeys.set(id, key);
  const res = await api<T>('POST', url, { ...body, key });
  failedKeys.delete(id);
  return res;
}

let replying = false;
export async function replyIssue(key: string): Promise<void> {
  const box = () => document.getElementById('reply-text') as HTMLTextAreaElement | null;
  const text = box()?.value.trim();
  if (!text || replying) return;
  replying = true;
  document.querySelector<HTMLButtonElement>('[data-action=reply-issue]')?.setAttribute('disabled', '');
  const [space, number] = [key.slice(0, key.lastIndexOf('/')), key.slice(key.lastIndexOf('/') + 1)];
  try {
    await sendOnce(`/api/issues/${encodeURIComponent(space)}/${number}/comments`, { text });
    const el = box();
    if (el && S.thread?.key === key && el.value.trim() === text) el.value = '';
    await Promise.all([loadThread(key), loadIssues()]);
  } catch (e) { toast((e as Error).message, { error: true }); }
  finally {
    replying = false;
    document.querySelector<HTMLButtonElement>('[data-action=reply-issue]')?.removeAttribute('disabled');
  }
}

/** Send a new request; it shows in the list at once. */
export async function sendRequest(space: string, text: string): Promise<Issue> {
  const issue = await sendOnce<Issue>('/api/capture', { space, text });
  S.issues = [{ comments: 0, ...issue }, ...S.issues.filter(i => issueKey(i) !== issueKey(issue))];
  return issue;
}

// quiet: a background poll (no error toasts). Renders only when something changed, so a poll never
// disturbs what is being typed; a new step of the assistant changes only its line. The open thread
// reloads when its request changed.
let loads = 0, doneAt = 0;
export async function loadIssues({ quiet = false }: { quiet?: boolean } = {}): Promise<void> {
  if (!S.github) return;
  const load = ++loads;
  const find = () => (S.thread ? [...S.issues, ...S.done].find(i => issueKey(i) === S.thread?.key) : undefined);
  try {
    const issues = await api<Issue[]>('GET', '/api/issues');
    let done = S.done;
    const gone = S.issues.some(i => !issues.some(x => issueKey(x) === issueKey(i)));
    if ((S.view.name === 'secretary' || S.watching.size) && (gone || !quiet || Date.now() - doneAt > 20000)) {
      done = await api<Issue[]>('GET', '/api/issues?done=1');
      doneAt = Date.now();
    }
    if (load !== loads) return; // a newer load answers
    if (JSON.stringify([issues, done]) === JSON.stringify([S.issues, S.done])) return;
    const rest = (list: Issue[]) => JSON.stringify(list.map(({ assistant, ...i }) => i));
    if (rest(issues) === rest(S.issues) && JSON.stringify(done) === JSON.stringify(S.done)) {
      S.issues = issues;
      for (const i of issues) {
        const el = [...document.querySelectorAll<HTMLElement>('[data-status]')].find(x => x.dataset.status === issueKey(i));
        if (el) el.outerHTML = assistantLine(i);
      }
      for (const f of afterRender) f();
      return;
    }
    const before = find();
    S.issues = issues; S.done = done;
    const after = find();
    rerender();
    if (S.thread && after && (before?.updatedAt !== after.updatedAt || before.comments !== after.comments || before.state !== after.state)) loadThread(S.thread.key);
  } catch (e) { if (!quiet) toast((e as Error).message, { error: true }); }
}

export async function wakeAssistant(key: string): Promise<void> {
  const i = S.issues.find(x => issueKey(x) === key);
  if (!i || i.assistant?.status === 'queued') return;
  i.assistant = { status: 'queued' };
  rerender();
  try { await api('POST', '/api/assistant/wake', { space: i.space, number: i.number }); } catch (e) { toast((e as Error).message, { error: true }); }
  await loadIssues({ quiet: true });
}
