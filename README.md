# dodo

A small self-hosted **personal (and family) secretary**: private git repos are the truth, GitHub issues are the inbox, and a clean, mobile-first web app is the view (inspired by classic task managers). See [docs/requirements.md](docs/requirements.md).

No dependencies: Node ≥ 22 and git.

## Quick start (local)

```sh
# 1. Create a Space (a git working copy of a private Space repo)
node scripts/init-space.js data/spaces/personal --name Personal --owner you@example.com --owner-name You \
  --timezone Europe/London [--remote git@github.com:you/dodo-personal.git]

# 2. Optional: import from a Todoist backup (put the zip, todoist-projects-tree.json and delta-*.json
#    into data/spaces/personal/import/todoist/ first; see docs/todoist-backup-format.md)
node scripts/import-todoist.js data/spaces/personal --commit

# 3. Configure and run
cp examples/config.example.json data/config.json   # edit: spaces, auth
npm start                                          # http://127.0.0.1:8787
```

For local use set `"auth": {"mode": "dev", "devEmail": "you@example.com"}` in `data/config.json`. `data/` is git-ignored.

## Layout

| Path | What |
|---|---|
| `server/server.js` | HTTP server: static UI + JSON API (§7 of the requirements), auth, roles |
| `server/store.js` | A Space = git working copy in [storage v3](docs/storage-format.md) (one YAML file per task, content only; created / updated from git); in-memory model, one commit per change (writes, moves, link rewrites), pull --rebase / push, newest file wins on conflicts |
| `server/engine.js` | Task / project / section operations on paths: create, rename and move (with sub-tasks and `[[links]]`), complete (recurring → next date + log), sparse ordering, archive |
| `server/format.js` | The file format: YAML subset, slugs, local dates, task / `project.yaml` / `space.yaml` files, links |
| `server/github.js` | Bot access to GitHub: GitHub App installation tokens or `GITHUB_TOKEN`; issues for the capture box |
| `public/` | The web app (vanilla ES modules, no build step); design tokens in `app.css`, see [docs/design.md](docs/design.md) |
| `public/lib/` | Shared by browser, server and scripts: dates + EN/RU parsing + recurrence, quick-add parser, data model |
| `scripts/` | `init-space.js`, `import-todoist.js`, `migrate-v3.js` (v1 JSON or v2 Markdown → v3 YAML), `validate.js` (schemas, folders, sections, file names, links; `--fix`) |
| `schemas/` | JSON Schemas for the frontmatter of tasks and project READMEs, and for `space.yaml` |
| `examples/space-template/` | What a new Space repo starts with: `AGENTS.md`, issue templates |
| `skills/dodo-space/` | Claude Code skill for editing a Space repo directly (format, renames, links, validation) |
| `test/` | `npm test` (parsers, file format, engine, import, git sync between two clones) |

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
- `apiTokens`: hashed tokens for local tools such as the MCP server (`Authorization: Bearer <token>`); make one with `npm run create-token`.

## Agents and direct edits

Each Space has a short `AGENTS.md`. Agents work with a Space in two ways.

**Through dodo: the MCP server** (`mcp/dodo-mcp.js`), for everyday changes. It calls the running dodo server's API, so changes get the same checks, commits and sync as the app. Tools: overview, list/get/create/update/complete/reopen/delete tasks, quick add, comments, moves between Spaces, projects and sections, secretary requests, sync.

```sh
npm run create-token -- --email you@example.com --name claude   # token -> ~/.config/dodo/token (600), hash -> config
# restart the dodo server, then add the MCP server to Claude Code:
claude mcp add --scope user dodo -- node "$PWD/mcp/dodo-mcp.js"
```

For Claude Desktop / Cowork, add the same command (`node /path/to/dodo/mcp/dodo-mcp.js`) under `mcpServers` in its config. `DODO_URL` (default `http://127.0.0.1:8787`) and `DODO_TOKEN_FILE` (default `~/.config/dodo/token`) can be set in the server's `env`. The token acts as that member: an agent can do what they can.

**Directly in the repo**, for bulk work (reorganising projects, imports, richer formats): agents follow the `dodo-space` skill and validate before committing:

```sh
npx -y -p github:fedor57/dodo dodo-validate .     # in a Space repo, without a dodo checkout
ln -s "$PWD/skills/dodo-space" ~/.claude/skills/  # install the skill for Claude Code (from this repo)
```

## Status of v1

Done: sidebar with Spaces/favorites/nested projects and counts, Inbox / Today (overdue + reschedule, filter chips) / Upcoming (week strip, days) / Project (sections, subtasks sorted by priority and closeness of the deadline or date, drag to another section or onto a sidebar project to move) / Search (Cyrillic-aware) / Space overview per person / Secretary (capture → issue, open issues with state); quick add with live EN/RU parsing, inline highlights and chips; date picker (natural language, quick options, calendar, time, repeat); project picker; task detail (title, markdown description, subtasks, comments, project/date/deadline/priority/assignee/source, prev/next, duplicate, copy link, delete); complete with undo, recurring tasks move to the next date; projects and sections CRUD; light/dark/system theme; mobile drawer, FAB, bottom sheets, swipe right to complete / left to schedule; installable icon + manifest; keyboard `q`, `/`, `g i|t|u|s`, `Esc`; import from Todoist backup; storage v3 (plain YAML, content only, path ids, `[[links]]`, archive) with migration from v1 and v2; schemas + validator; git sync with merge.

Not yet: webhooks (polls every 45 s instead), offline cache, task drag-and-drop on mobile, browsing `archive/` in the app, automatic secretary runs for capture-box requests.

## License

MIT, see [LICENSE](LICENSE).
