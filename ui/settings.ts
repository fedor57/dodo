// Settings: what dodo is connected to, in tabs. Calendars and Task reminders (Google accounts, signed
// in at /google/connect) and Secretary AI (the user's own Claude, woken by their requests).
import { S, rerender, spaceOf } from './core.ts';
import { api } from './api.ts';
import { esc } from './markup.ts';
import { icon } from './icons.ts';
import { toast, confirmDialog } from './pickers.ts';
import { ASSISTANT_PROMPT } from '../shared/assistant.ts';
import type { AssistantInfo, CalendarConnections, Connections } from '../shared/types.ts';

const TABS = { calendars: 'Calendars', reminders: 'Task reminders', secretary: 'Secretary AI' } as const;
type Tab = keyof typeof TABS;
const tabOf = (x: string | undefined): Tab => (x && Object.hasOwn(TABS, x) ? x as Tab : 'calendars');

let google: Connections | null = null;
let calendars: CalendarConnections | null = null;
let failed = '';

/** What the page shows, loaded when it opens. */
export async function loadSettings(): Promise<void> {
  failed = '';
  const get = async <T>(url: string, set: (x: T) => void): Promise<void> => { try { set(await api<T>('GET', url)); } catch (e) { failed = (e as Error).message; } rerender(); };
  // The calendars are asked from Google, which takes a moment: only for their tab.
  await Promise.all([
    get<Connections>('/api/connections', x => { google = x; }), loadAssistant(),
    ...(tabOf(S.view.params.tab) === 'calendars' ? [get<CalendarConnections>('/api/connections/calendars', x => { calendars = x; })] : []),
  ]);
}

export function viewSettings(tabParam: string | undefined): string {
  const tab = tabOf(tabParam);
  const body = { calendars: calendarsTab, reminders: remindersTab, secretary: secretaryTab }[tab]();
  return `<div class="view-head"><h1>Settings</h1></div>
    <nav class="tabs settings-tabs">${Object.entries(TABS).map(([k, label]) => `<a href="#/settings/${k}"${k === tab ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
    ${failed ? `<p class="set-error">${esc(failed)}</p>` : ''}<div class="settings">${body}</div>`;
}

const LOADING = '<p class="faint">Loading…</p>';
const status = (on: boolean, html: string) => `<p class="set-status"><span class="dot${on ? ' on' : ''}"></span><span>${html}</span></p>`;
// A <details> keeps its state over re-renders by its id (app.ts).
const more = (id: string, title: string, html: string) => `<details id="${id}"><summary>${title}</summary>${html}</details>`;
const copyBtn = (text: string, label = 'Copy') => `<button class="link" data-action="copy-text" data-text="${esc(text)}">${label}</button>`;
export const copyText = (text: string): void => { navigator.clipboard?.writeText(text).then(() => toast('Copied', { timeout: 1500 }), () => toast('Could not copy', { error: true })); };

// ---------- Google ----------
function notSetUp(c: Connections): string {
  return `<p>Google isn't set up on this dodo server yet.</p>${c.owner ? more('set-google', 'How to set it up', `<ol class="steps">
      <li>In Google Cloud, create an OAuth client of type "Web application" with this redirect address: <code>${esc(location.origin)}/google/callback</code> ${copyBtn(`${location.origin}/google/callback`)}</li>
      <li>Download its JSON file to the server and name it in <code>data/config.json</code>: <code>"google": { "clientFile": "…" }</code></li>
      <li>Restart dodo.</li></ol>`) : '<p class="faint">Ask the person who runs it.</p>'}`;
}

function remindersTab(): string {
  if (!google) return LOADING;
  const intro = '<p>Turn on the bell of a task, and Google Tasks reminds you on your phone and shows the task in Google Calendar. Ticking it off there completes it in dodo.</p>';
  if (!google.google) return intro + notSetUp(google);
  return intro + (google.tasksAccount
    ? status(true, `Connected to <b>${esc(google.tasksAccount)}</b>`) + `<p><a class="btn outline" href="/google/connect?tasks=1">Connect again</a></p><p class="faint">To use another account, or if reminders stopped coming.</p>`
    : status(false, 'Not connected') + `<p><a class="btn primary" href="/google/connect?tasks=1">Connect Google Tasks</a></p><p class="faint">Sign in with your own Google account. If Google says it hasn't verified dodo, choose Advanced, then go on to dodo.</p>`);
}

function calendarsTab(): string {
  if (!google) return LOADING;
  const intro = '<p>Events from Google calendars show up on the boards. dodo only reads them.</p>';
  const name = (space: string) => esc(spaceOf(space)?.name || space);
  const list = !calendars ? LOADING : calendars.synced.length
    ? `<h2>In dodo</h2>${calendars.synced.map(c => `<div class="set-row"><span class="grow">${esc(c.name || c.id)}</span><span class="faint">${name(c.space)}</span></div>`).join('')}` : status(false, 'No calendar is shown in your Spaces yet');
  if (!google.google) return intro + list + notSetUp(google);
  if (!google.owner) return `${intro}${list}<p class="faint">An owner of a Space connects its calendars.</p>`;
  if (!calendars) return intro + list;
  const accounts = calendars.accounts.map(a => `<h2>${esc(a.email)}</h2>${a.error ? `<p class="set-error">${esc(a.error)}</p>`
    : a.calendars.map(c => `<div class="set-row"><span class="grow">${esc(c.name)}${c.primary ? ' <span class="faint">main</span>' : ''}</span>${c.space ? `<span class="faint">in ${name(c.space)}</span>` : copyBtn(c.id, 'Copy ID')}</div>`).join('')}`).join('');
  return `${intro}${list}
    ${accounts ? more('set-cal-accounts', 'Connected accounts and all their calendars', accounts) : ''}
    ${more('set-cal-add', 'Show another calendar in dodo', `<p>For now this is done on the server: add the calendar to <code>calendars</code> in <code>data/config.json</code> with its ID from the list above, and restart dodo.</p>
      <pre>{ "space": "family", "id": "family",\n  "google": { "account": "…", "calendar": "…" } }</pre>`)}
    <p><a class="btn outline" href="/google/connect">Connect ${calendars.accounts.length ? 'another' : 'a'} Google account</a></p>`;
}

// ---------- Secretary AI ----------
function secretaryTab(): string {
  const a = S.assistant;
  if (!a) return LOADING;
  const intro = '<p>Connect your own Claude as the secretary. It starts by itself when you send a request or a reply, and reports back in dodo. It is yours alone: it gets only your requests, and reaches only the Spaces you are in. It runs on your Claude plan.</p>';
  const since = a.since ? ` since ${new Date(a.since).toLocaleDateString([], { day: 'numeric', month: 'long' })}` : '';
  return a.connected
    ? `${intro}${status(true, `Claude is connected${since}`)}<p><a class="btn outline" href="#/secretary">Open Secretary</a> <button class="btn outline" data-action="disconnect-assistant">Disconnect</button></p>
      ${more('set-ai', 'Setup steps, prompt and a new token', setupSteps('Replace'))}`
    : `${intro}${status(false, 'Not connected')}<p class="faint">Needs a paid Claude plan with Claude Code on the web. It takes about five minutes, once.</p>${setupSteps('Connect')}`;
}

function setupSteps(button: string): string {
  const mcp = `${location.origin}/mcp`;
  return `<ol class="steps big">
    <li><b>Give Claude access to dodo.</b> In Claude, open <a href="https://claude.ai/customize/connectors" target="_blank" rel="noopener">Connectors</a> and add a custom connector with this address, then sign in and allow it:<br><code>${esc(mcp)}</code> ${copyBtn(mcp)}</li>
    <li><b>Make a task.</b> Open <a href="https://claude.ai/code/routines" target="_blank" rel="noopener">scheduled tasks</a>, choose <b>New task</b> (Cloud, if it asks) and name it "Dodo secretary". Paste this as its prompt:<br>
      <button class="btn outline small" data-action="copy-prompt">${icon.copy(14)} Copy the prompt</button>
      ${more('set-prompt', 'Read it first: it says what Claude may do', `<pre>${esc(ASSISTANT_PROMPT)}</pre>`)}</li>
    <li><b>Choose its settings.</b>
      <ul><li>Trigger: <b>API</b>, and no schedule.</li>
      <li>Connectors: keep dodo, and add only what the secretary may use, such as your calendar. Remove the rest.</li>
      <li>Repository: if it asks for one, any will do; it isn't used.</li>
      <li>Model: Sonnet is enough.</li></ul></li>
    <li><b>Connect it here.</b> Click <b>Create</b> in Claude and copy the token, which is shown only once. The fire URL is next to the API trigger under <b>Edit</b>.
      <label class="field"><span>Fire URL</span><input type="text" id="fire-url" autocomplete="off" spellcheck="false" placeholder="https://api.anthropic.com/v1/claude_code/routines/…/fire"></label>
      <label class="field"><span>Token</span><input type="password" id="fire-token" autocomplete="off" placeholder="sk-ant-…"></label>
      <button class="btn primary" data-action="connect-assistant">${button}</button>
      <p class="faint">The token can only start this one task. dodo keeps it on the server and never shows it again.</p></li>
  </ol>`;
}

export async function loadAssistant(): Promise<void> {
  try { S.assistant = await api<AssistantInfo>('GET', '/api/assistant'); rerender(); } catch (e) { console.warn('assistant', e); }
}

export const copyPrompt = (): void => copyText(ASSISTANT_PROMPT);

let connecting = false;
export async function connectAssistant(): Promise<void> {
  if (connecting) return;
  connecting = true;
  const f = (id: string) => document.getElementById(id) as HTMLInputElement;
  try {
    S.assistant = await api<AssistantInfo>('POST', '/api/assistant', { url: f('fire-url').value.trim(), token: f('fire-token').value.trim() });
    f('fire-url').value = f('fire-token').value = '';
    document.getElementById('set-ai')?.removeAttribute('open');
    rerender();
    toast('Claude is connected');
  } catch (e) { toast((e as Error).message, { error: true }); } finally { connecting = false; }
}

export async function disconnectAssistant(): Promise<void> {
  if (!await confirmDialog('Disconnect Claude?', 'New requests will wait until you ask an assistant to process them. The task in Claude stays: delete it there if you no longer need it.', { ok: 'Disconnect' })) return;
  try { S.assistant = await api<AssistantInfo>('DELETE', '/api/assistant'); rerender(); } catch (e) { toast((e as Error).message, { error: true }); }
}
