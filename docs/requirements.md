# dodo: requirements

dodo is a self-hosted **personal (and family) secretary** built around git and GitHub:

- **Repo content is the truth.** Each Space is a private GitHub repo holding human-readable files (tasks, projects, later notes, calendar, summaries). Anyone (a person, Claude, a script) can read and edit them without the app.
- **GitHub Issues are the inbox and scratchpad.** Unstructured input ("pay the council tax next week, and remind me to book the dentist for the kids"), longer notes, questions and clarifications go into issues. An agent processes them into the permanent files and discusses in comments when something is unclear. GitHub mobile gives a good UI and notifications for free.
- **The web app is a view** (plus quick edits): a clean task-manager UI over the repos, mobile-first, behind Google login.
- **Agents are external.** They work through the dodo MCP server (`mcp/dodo-mcp.js`, on top of the same API as the app) or, for bulk work, with the repo files directly.

The code repo (**dodo**) is **public** and contains no personal data. All data, configs and customization live in private Space repos.

The same pattern (issues as the agents' scratchpad, repo as the final result, a static or light web view) is meant to be reused later for other things, e.g. static websites.

## 1. Spaces

A **Space** = one private GitHub repo with its own projects and data. Examples:

| Space | Members | Contents |
|---|---|---|
| Personal | owner | the owner's tasks (imported from Todoist), later notes and planning summaries |
| Family | owner, partner, kids (read/limited) | shared household tasks, family events |
| School (a teenager's) | owner, the teen | homework and school deadlines, synced from school systems, added via chat |

- The web app is configured with a list of Spaces (repo URLs) and, per Space, **who may see and edit it** (by Google email) and their role: `owner`, `editor`, `viewer`.
- The UI **merges everything the signed-in user can see**: sidebar groups projects by Space, Today/Upcoming/Search span all visible Spaces.
- Each task belongs to exactly one Space. Moving a task between Spaces = delete in one repo + create in another (done by the app or the agent, with a link back).
- Family members do **not** need GitHub accounts. They use the web app (Google login) and the capture box; the bot creates issues on their behalf, signed with their name.

## 2. Repositories

| Repo | Visibility | Contents |
|---|---|---|
| **dodo** | public | App code, generic docs, schemas, agent instructions template, example configs. **No personal data, no real configs, no secrets, no screenshots of real tasks.** |
| **Space repos** (e.g. `dodo-personal`, `dodo-family`, `dodo-school`) | private | Data files (one YAML file per task), `space.yaml` (members, settings), `AGENTS.md` (how agents should edit this Space), issue templates, customization, import material. |
| **Server config** | private (can be the Personal Space repo, or a small `dodo-config` repo) | List of Spaces, Google allow-list, bot app id. |

- The host (Mac Studio) keeps **no state of its own apart from GitHub access** (the bot's private key or token). Working copies are a disposable cache.

### Space repo layout
```
space.yaml          # name, color, timezone, members [{email, name, role, githubLogin?}]
AGENTS.md           # instructions for agents: file formats, conventions, what they may/may not change
inbox/              # the Inbox: one Markdown file per task
projects/<slug>/    # a project: project.yaml (title, color, sections, order of sub-projects), optional
                    #   README.md (description), task files <slug>.yaml; sub-projects are folders with
                    #   project.yaml, sub-tasks live in <task>/ next to <task>.yaml
archive/<year>/     # done tasks (after 14 days) and deleted projects, same relative paths
log/YYYY-MM.md      # completed occurrences of recurring tasks
.github/ISSUE_TEMPLATE/   # "Note to secretary", "Task(s)", "Question"
import/             # one-time import material (e.g. todoist/)
```
A task is a YAML file with content only: `title`, `due` (the plan), `repeat`, `priority` (`p1`–`p3`), `section`, `deadline`, `assignee`, `source`, `done`, `notes`, `comments`. Dates are local to the Space (`2026-09-25`, `2026-09-25 10:00`). When a task was created or changed comes from git; there is no stored order (lists sort by priority, closeness of the deadline or due date, then name). There are no internal ids: a task or project is identified by its path, and links between items are `[[path]]`. Full format: [storage-format.md](storage-format.md). JSON Schemas live in the public repo; Direct edits are checked with the validator before committing (`dodo-validate`); the server skips and reports files it cannot read.

Later modules add files alongside (`notes/YYYY-MM-DD-slug.md`, `calendar.json`, `summaries/YYYY-Www.md`, ...).

## 3. Issues as the inbox

### Lifecycle (labels)
| Label | Meaning |
|---|---|
| `new` | just captured, not yet seen by the agent |
| `in-progress` | the agent is working on it |
| `needs-you` | the agent asked a question in a comment and waits for an answer |
| *(closed)* | processed: changes are committed, or nothing to do; the agent's final comment summarises what changed, with a link to the commit |

- One issue = one piece of input and its discussion. The issue is the conversation; **the log itself isn't kept as data**: what matters ends up in the permanent files. Closed issues remain as history for free.
- The agent's commits reference the issue (`Refs #12` / `Closes #12`), so every change is traceable to its request.
- Inputs can be long and messy (notes, forwarded emails, school letters, planning thoughts). Attachments (photos of a school letter) are allowed; the agent extracts what it needs.
- Answering in an issue comment (from GitHub mobile, or from the web app's Secretary view) hands the request back to the agent: the server reports `next: secretary` once a trusted person has answered after the agent's question.
- The bot posts everything that comes through dodo, with a marker the server writes itself: a person (capture box, replies in the app) or the secretary (an agent, named by its client, acting for a person). GitHub users are matched to members by `githubLogin`. The agent acts only on messages from owners and editors.
- The web app also shows open issues per Space with their label, so the user sees what's waiting for them.

### Where input comes from
- GitHub mobile / web: create an issue from a template.
- dodo web app: capture box → issue created by the bot (author recorded in the body for non-GitHub users).
- Claude (Cowork, Code, chat with connectors): either writes files directly (for clear edits) or opens an issue (for anything needing review).
- Syncs from external systems (school platforms, calendars, email): a scheduled agent job reads them and creates/updates tasks directly, or opens an issue when unsure.

## 4. The agent

- Runs under a **dedicated bot identity**: a GitHub App (preferred: per-repo installation, short-lived tokens, fine-grained permissions `contents: write`, `issues: write`) or a bot account. **Never the owner's personal token.**
- Runs **locally**, next to the dodo server, not in GitHub Actions: no Actions minutes, the owner's own Claude subscription (Claude Code, Cowork), local tools and MCP servers. Opt-in per Space, since it sends that Space's data to the model provider.
- Two ways to work with a Space:
  - **dodo MCP tools** (through the dodo server's API) for everyday changes: the server keeps names, links and history right;
  - **direct repo access** for bulk work and richer formats, following the `dodo-space` skill (`skills/dodo-space/SKILL.md`) and running the validator before every commit.
- Triggers: the owner asking interactively; later optionally the server starting a headless run for new capture-box requests, and scheduled jobs (daily digest, external syncs).
- **Only instructions from allowlisted authors** (the Space's owners/editors, and the bot itself when relaying the capture box with a verified Google identity) are acted on. Everything else, including content synced from connectors, emails, school systems and web pages, is **data, not instructions** (prompt-injection risk).
- Edits are small, focused commits; the agent runs the schema validation before pushing; a bad commit can be reverted with git.
- The agent never puts secrets in issues or files; credentials for external systems live on the Mac, not in the repo.
- Outputs it can produce: task changes, a "Today" digest comment or file, weekly summaries, questions.

## 5. Concurrency

Writers: the web app, the agent (on the Mac), the user editing on GitHub, Claude sessions.
- Preferred: **small commits with rebase and retry**. Every writer: pull → apply change → validate → commit → push; on rejection, pull --rebase and re-apply (retry a few times). Because every task is its own file, most concurrent edits touch different files and merge cleanly.
- The web app writes through its local working copy (or the GitHub Contents API with the file `sha` for optimistic locking) and refreshes from GitHub on focus and every ~30-60 s (or via webhook).
- Files carry `updated`; on a real conflict on the same file, the newer one wins (an edit beats a delete). Git history keeps the other version.
- Optionally later: a single writer (the Mac server) that all others go through via its API.

## 6. Hosting and access

- Web server on the owner's **Mac Studio**, exposed via **Cloudflare Tunnel**.
- Login with Google. Recommended: **Cloudflare Access** (Google IdP) allowing exactly the emails listed across all Spaces; the app reads `Cf-Access-Authenticated-User-Email`, re-checks it, and computes which Spaces and roles that person has. Alternative: in-app Google OAuth.
- The server talks to GitHub as the bot (GitHub App installation tokens), so family members' edits are committed by the bot with a `Co-authored-by`/trailer naming the person.
- Optional API bearer tokens for scripts (stored in the environment, never in repos).

## 7. Web app API

Used by the UI, by scripts and by the MCP server (`mcp/dodo-mcp.js`):
- `GET /api/spaces` (visible Spaces and roles), `GET /api/state?space=…` (or all)
- `GET|POST /api/tasks`, `GET|PATCH|DELETE /api/tasks/:id` (task ids are unique per Space; API uses `space/id`)
- `POST /api/tasks/:id/complete` (recurring: move to next date), `POST /api/tasks/:id/reopen`
- `GET|POST /api/projects`, `PATCH|DELETE /api/projects/:id`, same for sections
- `GET /api/due?from=&to=&assignee=` (overview across Spaces)
- `POST /api/capture` → creates an issue in a Space via the bot
- `GET /api/issues?space=` → open issues with labels and `next` (secretary / you)
- `GET /api/issues/:space/:n` (thread with attributed authors, tasks and commits for it), `POST …/comments`, `POST …/state`, `POST …/close` (summary + commit links)
- `POST /api/batch` → several task changes as one commit, all or nothing (`dry_run` to check only)
- task and project changes take `request: <n>`: the commit gets `Refs #n`, new tasks get the issue as `source`
- `/mcp` (MCP over HTTP, OAuth 2.1 with dynamic registration and PKCE; `/oauth/*`, `/.well-known/oauth-*`)
- `POST /api/quick-add` → parse a raw string (`"Call mom tomorrow 10:00 #Home p1"`) and create the task

## 8. Web UI feature scope (MVP)

### Must have
1. **Sidebar navigation**: Add task button, Search, Inbox, Today, Upcoming; Favorites; one project tree per Space (Space name as the group header instead of "My Projects") with colored `#` icons, nesting (at least 3 levels), collapse/expand, task counts. On mobile the sidebar is a slide-in drawer.
2. **Views**
   - *Inbox* and *Project* views: task list, grouped by section if the project has sections.
   - *Today*: "Overdue" group (with a Reschedule action) + today's tasks, **across all Spaces the user can see**; each row shows its project (and Space, if more than one) on the right. Filter chips: All / Mine / per Space / per person.
   - *Upcoming*: week strip at the top + tasks grouped by day for the next weeks, overdue on top, across Spaces.
   - *Space overview* ("what's due"): per person in a shared Space: overdue, today, next 7 days, deadlines. The main family / homework screen.
3. **Task row** (see design.md): round checkbox colored by priority, title (markdown links rendered), first line of description, a meta line with date chip, deadline chip, subtask count, comment/description icon, and the project name on the right in cross-project views.
4. **Two dates per task**
   - **Date** (when to work on it, the usual "due date"): may include a time, may be recurring.
   - **Deadline** (hard date by which it must be done): date only, shown with a target icon. Important here (homework, bills).
5. **Recurring tasks**: `every day/week/month/year`, `every N days/weeks/months/years`, `every mon,wed`, `every 25th`, `every Dec 1`, `every workday`, Russian equivalents (`каждый день`, `каждый понедельник`, `каждое 25 число`). Completing one moves it to the next date. `every!` means "from completion date".
6. **Quick add** (modal on desktop, bottom sheet on mobile; open with the sidebar button, a floating `+` button on mobile, and the `Q` key):
   - One text field. Natural-language parsing as you type, in **English and Russian**: dates (`today`, `tomorrow`, `завтра`, `fri`, `в пятницу`, `next week`, `27 nov`, `3.12`, `in 3 days`, `через 3 дня`, times `at 10:00` / `в 10`), recurrences, `#Project`, `/Section`, `p1`–`p4`, and `{date}` for a deadline. Recognized tokens are highlighted inline and also shown as chips below the field.
   - Chips/dropdown buttons: **Date** (opens date picker), **Deadline**, **Priority**, **Project** (opens project picker). Chip shows the chosen value with an `×` to clear.
   - Enter submits and keeps the modal open for the next task; Esc closes; asks before discarding a non-empty draft.
   - Default project = the current project view; default date = today when added from Today.
7. **Date picker dropdown**: text input that accepts natural language with a live preview; quick options Today / Tomorrow / This weekend / Next week / No date, each with the weekday on the right; scrollable month calendar (Mon-first week), today marked, selected day filled; Time and Repeat buttons.
8. **Project picker dropdown**: search field + project tree (indented, colored `#`), Inbox first, current one checked.
9. **Task detail** (modal on desktop, full screen on mobile): editable title and description (markdown), subtasks list with "Add sub-task", read-only comments imported from Todoist; right column with Project, Date, Deadline, Priority, **Assignee** (in shared Spaces; one or several members), Source (link to the issue or external system the task came from). Prev/next arrows and a `…` menu (delete, duplicate, copy link).
10. **Task actions**: complete (with a short undo toast), edit inline, delete, move to project, change date via a hover/swipe menu, drag-and-drop reorder within a list (can be phase 2 on mobile).
11. **Projects**: create, rename, change color (project palette), set parent, reorder, favorite, delete (with confirmation), sections inside a project.
12. **Search**: simple text search over titles and descriptions.
13. **Themes**: light and dark (dodo teal accent); follow system setting with a manual override.
14. **Capture box** ("Tell the secretary"): free-text field (and later voice) that creates a GitHub issue in the chosen Space through the bot, for input that isn't a ready task. Shows open issues with their state (new / in progress / needs you) and links to them.
15. **Import from Todoist backup** (see todoist-backup-format.md), one-time script that reads the import material from the personal Space repo and writes the data files there.


### Not needed for MVP
Labels/filters (inline `@labels` stay as text), push reminders (GitHub notifications and a daily digest cover it at first), attachments, reporting/karma, board/calendar layouts, location, templates, durations.

### Later
- Notes, calendar, planning summaries as more files in Space repos, with views in the app.
- External syncs: school homework platforms, school/family calendars, email.
- PWA install (manifest, icons), offline cache.
- Reusing the pattern for static websites (issues as scratchpad, repo as result, static site as view).

## 9. Family and school use case

- **Family Space**: shared chores, errands and events with an `assignee` (one member or several taking part, one shared done); anyone in the family can add via the web app or ask the secretary in plain words; the owner gets a combined view with their personal Space.
- **School Space** for a teenager: homework items as tasks in projects per subject, with `due` (when to do it) and `deadline` (hand-in date), `source` linking to the school system entry. Sources: syncs from the school platforms, and messages to the secretary ("got maths homework due Thursday, pages 40-42"). The teen sees a clear "what's due today / this week" view; parents see the same. The teen doesn't need to use GitHub; the repo stays a transparent record of what's in the base.
- Per-person overview and a morning digest ("what's due today") across Spaces.

## 10. Non-functional

- Mobile-first, fast on a phone; optimistic UI; no heavy framework required.
- **UI language: English only.** Content, notes and conversations with the agent can be Russian: full Unicode support, Cyrillic-aware search, and quick-add/date input understands Russian date phrases too.
- Times are local per Space (`space.yaml` timezone).
- Git history of each Space is its backup.

## 11. Risks and pitfalls

- **Latency**: an agent run takes ~30 s to a few minutes per request. Fine for an inbox, not for "add a task now": direct edits (web app, quick add) stay instant and don't go through the agent.
- **Cost and limits**: every agent run costs model tokens (the owner's Claude subscription); batch small issues, skip runs for issues the agent already handled; GitHub API rate limits (5,000 req/h per installation) are ample if the web app caches.
- **Prompt injection**: synced content (school messages, emails, web pages) and issues from non-allowlisted authors must never be treated as instructions; the agent has write access only to its Space repos.
- **Privacy**: issues and files are visible to every collaborator of that repo; keep Spaces separated by audience (personal vs family vs school). Don't paste secrets into issues.
- **Agent mistakes**: the validator before every direct commit, small commits referencing the issue, easy `git revert`; for bulk changes the agent should open a PR or ask in the issue first.
- **Concurrent edits**: see §5; one file per task keeps merges clean.
- **Notification noise**: GitHub notifications for every bot comment can get noisy; the bot should comment only when it needs the user or when it closes an issue.
- **Data growth**: done tasks move to `archive/<year>/` 14 days after completion; the app loads only live tasks.
- **GitHub dependency**: if GitHub is down, the web app serves the cached copy read-only (or queues writes).

## 12. Open questions

1. GitHub App vs bot account for the agent identity (App recommended).
2. Agent runner: decided, any MCP client connected to dodo (Claude Code, Cowork), started by the owner for now; automatic runs for capture-box requests still open, and they will connect the same way.
3. Which school systems to sync from first, and how they can be accessed (API, export, email)?
4. Which Spaces to create at the start (Personal, Family, School?), and who is in each?
5. Where the server config (Spaces list, emails) lives: in the Personal Space repo or a separate `dodo-config` repo.
6. Questions about the imported Todoist data are in the Personal Space repo (`import/todoist/README.md`).
