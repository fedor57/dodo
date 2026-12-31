# dodo

A self-hosted **personal and family secretary**. You say what is on your mind, your own AI assistant sorts it, and everyone sees their day on a phone, a laptop or an E Ink board on the wall.

## Principles

1. **You own your data.** It is plain files in git repos that belong to you, with their whole history. dodo is one way to see and change them. Without it, everything is still there and readable.
2. **An agent-native text format.** One small text file per thing, named after it, that a person and an AI agent read equally well. dodo runs no AI model: your own assistant works through dodo's tools, with your rights, or on the files directly.
3. **Don't duplicate.** Each fact is written once, and everything else links to it or is computed from it. A calendar event is not copied into a task, and a goal's progress comes from what you complete; you only write down what happened outside dodo.

## A place for each kind of thing

A classic todo app has one kind of record, and everything has to fit into it: the insurance, the piano practice, the dentist, the summer you hope for. The list grows, turns red and stops being read. dodo gives each kind of thing its own place and its own meaning of "done".

- **Projects hold.** A project is a lasting place, like Home or Money. It says where a task belongs and has no end. What waits there is something to pick from, not a debt.
- **Goals aim.** A goal says why things matter: this week, this month, this year, or in life. It contains nothing. It links to tasks, projects and calendar events wherever they are, and one task may count for several goals. When you move on, the goal ends and nothing is left hanging.
- **Goals look back.** The page shows what happened for each goal, never a percentage or anything late. A check is progress and comes by itself from what you complete. A star is a result, and only you can say, in your own words, that you reached one. You can name it in advance as an empty star.
- **A goal is a direction, not a checklist.** Everything is created twice, first in the mind: the vision says what it looks like when it's so. The steps are yours; the result happens.
- **Efforts are encouraged, never punished.** Practice, sport and calling grandma are not tasks to finish. Skipping a day breaks nothing and leaves no red item.
- **Pressure, not plans.** An item says what happens if it waits: a fixed time, a hard deadline, "about weekly", or nothing at all. When you mean to do it is a short plan for the week that is easy to change.
- **Shared by choice.** A family shares a Space, and each person has their own. A private goal may count shared work, and the others never see the goal.

The reasons in full: [docs/product.md](docs/product.md). The files: [docs/storage-format.md](docs/storage-format.md). All docs: [docs/](docs/README.md).

## How it is built

Private git repos are the truth, GitHub issues are the inbox, and a mobile-first web app is the view. It is TypeScript, run directly by Node (≥ 23.6, type stripping) with git. Two packages: `esbuild` bundles the web UI into `public/dist/` (the server does it on start) and `typescript` checks types (`npm test`).

## Quick start (local)

```sh
npm install

# 1. Create a Space (a git working copy of a private Space repo)
node scripts/init-space.ts data/spaces/personal --name Personal --owner you@example.com --owner-name You \
  --timezone Europe/London [--remote git@github.com:you/dodo-personal.git]

# 2. Optional: import from a Todoist backup (put the zip, todoist-projects-tree.json and delta-*.json
#    into data/spaces/personal/import/todoist/ first; see scripts/todoist-backup-format.md)
node scripts/import-todoist.ts data/spaces/personal --commit

# 3. Configure and run
cp examples/config.example.json data/config.json   # edit: spaces, auth
npm start                                          # http://127.0.0.1:8787
```

For local use set `"auth": {"mode": "dev", "devEmail": "you@example.com"}` in `data/config.json`. `data/` is git-ignored.

## Layout

| Path | What |
|---|---|
| `server/server.ts` | Starts the server: config, Spaces, routes, UI build, HTTP, the background sync timer |
| `server/config.ts`, `server/identity.ts`, `server/errors.ts` | Loading the config; who is asking (API tokens, OAuth, Cloudflare Access) and the one `User` object their request gets: their Spaces, their own assistant and Google accounts, nothing else (API routes never see the whole server; `test/tenants.test.ts` tries to break this); `HttpError` / `fail` |
| `server/api/` | The JSON API: `router.ts`, `input.ts` (checks of what clients send), `shape.ts` (the API's view of a Space), `routes/` (one file per group of routes) |
| `server/http/` | Static files and CSP (`static.ts`), request bodies and JSON answers (`io.ts`), the remote MCP and its OAuth endpoints (`mcp.ts`), the wall board's routes (`board.ts`) |
| `server/store.ts` | A Space = git working copy in [storage v3](docs/storage-format.md) (one YAML file per task, content only; created / updated from git); in-memory model, one commit per change (writes, moves, link rewrites), pull --rebase / push, newest file wins on conflicts |
| `server/engine.ts` | Task / project / section operations on paths: create, rename and move (with sub-tasks and `[[links]]`), complete (recurring → next date + a tick in the task's file), sparse ordering, archive |
| `server/goals.ts`, `server/cross.ts`, `server/archive.ts` | Goals: what is in focus in a period and what happened for each, computed from linked tasks, projects and calendar events; links from a personal goal to the person's other Spaces; completed tasks read from the archive |
| `server/format.ts`, `server/kinds/` | The file formats: slugs, local dates, `project.yaml` / `space.yaml`, links; one module per kind of record (task and routine, goal, plan file, message, calendar event) |
| `server/plans.ts`, `server/messages.ts` | Changes to plan files (done, skip, move lines) and to messages (post, dismiss: a one-off goes, a repeating one is done for the day) |
| `server/calendar.ts`, `server/weather.ts` | Calendars as a read-only source (iCal → `sources/calendar/`); weather for the board |
| `server/board.ts`, `server/light.ts` | The wall board: server-rendered E Ink pages, fitted, never scrolling ([server/board.md](server/board.md)); its frontlight over ADB |
| `server/events.ts` | In-process events between parts that should not import each other (a board touch → the light) |
| `server/github.ts` | Bot access to GitHub: GitHub App installation tokens or `GITHUB_TOKEN`; one `IssueRepo` per Space for its requests, with tokens that open only that repo |
| `server/assistants.ts` | "Wake my assistant": starts a person's own Claude cloud task when they send a request or reply; URL and token in `data/assistants.json` |
| `ui/` | The web app (TypeScript, vanilla DOM), bundled by esbuild into `public/dist/` |
| `public/` | What the browser loads: `index.html`, `app.css` (design tokens, see [docs/design.md](docs/design.md)), icons, the bundle |
| `shared/` | Shared by the UI, server, MCP and scripts: the API types, dates + EN/RU parsing + recurrence, quick-add parser, ordering; the routine fields (`rhythm.ts`), plan lines (`lines.ts`), the day of a person or a family (`day.ts`), when messages show (`messages.ts`) |
| `mcp/` | The MCP server for agents (stdio `dodo-mcp.ts`; the same tools at `/mcp`): tools, the `secretary` prompt, the guides for agents (`guide/`) |
| `scripts/` | `init-space.ts`, `import-todoist.ts` (a Todoist backup → Space files, [format](scripts/todoist-backup-format.md)), `validate.ts` (schemas, folders, sections, file names, links; `--fix`), `migrate-*.ts` (one-time changes of the format), `create-token.ts`, `board-token.ts` |
| `deploy/` | Hosting on a Mac behind Cloudflare Tunnel + Access, launchd agents, [setting up a wall board](deploy/board.md) |
| `schemas/` | JSON Schemas for the frontmatter of tasks and project READMEs, and for `space.yaml` |
| `examples/space-template/` | What a new Space repo starts with: `AGENTS.md`, issue templates |
| `skills/dodo-space/` | Claude Code skill for editing a Space repo directly (format, renames, links, validation) |
| `test/` | `npm test`: type check (`tsc`), then the tests (parsers, file format, engine, import, git sync between two clones) |

## Configuration

`data/config.json` (or `$DODO_CONFIG`, or the first CLI argument):

```json
{
  "port": 8787, "host": "127.0.0.1",
  "auth": { "mode": "cloudflare" },
  "gitAuthor": { "name": "dodo-bot", "email": "dodo-bot@users.noreply.github.com" },
  "spaces": [{ "id": "personal", "path": "spaces/personal", "repo": "you/dodo-personal" }]
}
```

- Space `path` is relative to the config file. Members and roles (`owner`, `editor`, `viewer`) come from each Space's `space.yaml`.
- Optional `custom.css` next to the config file overrides the design tokens (see docs/design.md).
- `auth.mode`: `cloudflare` verifies the Cloudflare Access JWT (`auth.teamDomain` + `auth.aud`; run behind Cloudflare Tunnel + Access, keep `host` on 127.0.0.1); `dev` signs everyone in as `devEmail`.
- GitHub: `github.appId` + `github.privateKeyPath` in the config (or `GITHUB_APP_ID` + `GITHUB_APP_PRIVATE_KEY_PATH`; `GITHUB_TOKEN` also works) for pulling, pushing and issues. The server never uses the host's own git credentials: without GitHub access it works locally and the capture box is off.
- `apiTokens`: hashed tokens for local tools such as the MCP server (`Authorization: Bearer <token>`); make one with `npm run create-token` (`--client "Claude Code"` sets how the agent signs in request threads).
- `publicUrl`: the app's address (e.g. `https://dodo.example.com`), used for links in request threads.
- OAuth clients of the remote MCP endpoint are kept in `oauth.json` next to the config (token hashes only). Delete a client's entries, or the file, to revoke access.

## Agents and direct edits

Each Space has a short `AGENTS.md`. Agents work with a Space in two ways.

**Through dodo: the MCP server**, for everyday changes and for the secretary. Its tools go through the dodo API, so changes get the same checks, commits and sync as the app:
- tasks and projects: overview, list/get/create/update/complete/reopen/delete, quick add, comments, moves between Spaces, and `dodo_apply` (several changes as one commit, all or nothing, with a dry run);
- goals: `dodo_goals_get`, `dodo_goal_get`, `dodo_goal_save`, `dodo_goal_mark`, `dodo_goals_plan`, `dodo_goal_delete`;
- requests to the secretary (GitHub issues): `dodo_requests` (with whose turn it is), `dodo_get_request` (the thread with each author's verified identity and role), `dodo_request_reply`, `dodo_request_state`, `dodo_request_close` (summary plus links to the commits). Task changes take `request: <number>`, and the commit then says `Refs #<number>`. The bot posts everything: agents sign as the secretary, and people answering in the app sign with their own names;
- `dodo_guide`: the rules for agents (topics `secretary`, `tasks`, `goals`) plus each Space's conventions from its `AGENTS.md`. The `secretary` prompt (`/mcp__dodo__secretary` in Claude Code) processes the open requests.

Agents need nothing else: no repo access, `gh` or skill files.

**Remote (the dodo server's `/mcp`, OAuth):** connect with just the URL. The client registers itself, you approve it on a consent page behind the normal sign-in, and it acts as you, with your roles.

```sh
claude mcp add --transport http --scope user dodo https://<your-dodo-host>/mcp
```

For Claude Desktop, Cowork and claude.ai, add `https://<your-dodo-host>/mcp` as a custom connector. Other hosted assistants (Meta Muse, for one) connect the same way: the URL as a custom remote connector with OAuth; start a new chat afterwards so they see the tools. Behind Cloudflare Access, `/mcp`, `/oauth/token`, `/oauth/register` and `/.well-known/oauth-*` need a bypass (see `deploy/README.md`); `/oauth/authorize` stays behind Access.

**Local (stdio, `mcp/dodo-mcp.ts`)**, the same tools over the API with a token:

```sh
npm run create-token -- --email you@example.com --name claude   # token -> ~/.config/dodo/token (600), hash -> config
# restart the dodo server, then add the MCP server to Claude Code:
claude mcp add --scope user dodo -- node "$PWD/mcp/dodo-mcp.ts"
```

For Claude Desktop / Cowork, add the same command (`node /path/to/dodo/mcp/dodo-mcp.ts`) under `mcpServers` in its config. `DODO_URL` (default `http://127.0.0.1:8787`) and `DODO_TOKEN_FILE` (default `~/.config/dodo/token`) can be set in the server's `env`. The token acts as that member: an agent can do what they can.

**Directly in the repo**, for bulk work (reorganising projects, imports, richer formats): agents follow the `dodo-space` skill and validate before committing:

```sh
npx -y -p github:fedor57/dodo dodo-validate .     # in a Space repo, without a dodo checkout
ln -s "$PWD/skills/dodo-space" ~/.claude/skills/  # install the skill for Claude Code (from this repo)
```

## Status of v1

Done: sidebar with Spaces/favorites/nested projects and counts, Inbox / Today (overdue + reschedule, filter chips) / Upcoming (week strip, days) / Project (sections, subtasks sorted by priority and closeness of the deadline or date, drag to another section or onto a sidebar project to move) / Search (Cyrillic-aware) / Space overview per person / Secretary (capture → issue, open issues with state); quick add with live EN/RU parsing, inline highlights and chips; date picker (natural language, quick options, calendar, time, repeat); project picker; task detail (title, markdown description, subtasks, comments, project/date/deadline/priority/assignee/source, prev/next, duplicate, copy link, delete); complete with undo, recurring tasks move to the next date; projects and sections CRUD; light/dark/system theme; mobile drawer, FAB, bottom sheets, swipe right to complete / left to schedule; installable icon + manifest; keyboard `q`, `/`, `g i|t|u|s`, `Esc`; import from Todoist backup; storage v3 (plain YAML, content only, path ids, `[[links]]`, archive) with migration from v1 and v2; schemas + validator; git sync with merge.

Secretary: requests from the add dialog, with whose turn it is, the thread and replies in the app (a reply to a finished request reopens it), the last finished ones (a click opens the thread with the report), a person's own Claude started by their requests (Settings, Secretary AI; dodo itself runs no model) with its steps shown live, MCP tools for processing requests (stdio and remote with OAuth).

Dashboards (v1.0, December 2026): routines with a pressure (`at`, `cadence`, `aim`), week plan files with day lines, `who` and `name`; the personal Board, the family Board (a column per person), person and family weeks, the Plan of a Space, Review; calendars as a read-only source; messages for the board (one-off or repeating, with alerts); the E Ink wall board (device token, layouts, night screen, frontlight, weather, change polling, a service worker for outages); MCP tools for plans, events and messages.

Goals: by week, month, season, year or in life, a page that looks back at what happened for each; progress from completed tasks, projects and checked calendar events, results in the person's own words; a personal goal may link to shared Spaces without showing there; the same through MCP tools. Completed tasks of a project, also archived ones, listed and reopened in the app.

Not yet: webhooks (polls every 45 s instead), offline cache, task drag-and-drop on mobile, waking an assistant for requests and comments written on GitHub.

## License

MIT, see [LICENSE](LICENSE).
