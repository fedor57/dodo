# dodo

A self-hosted family task manager: each Space is a git repo of YAML task files; a Node server
serves a web app, a JSON API and an MCP server for agents. See README.md and docs/.

## Code

Strict TypeScript everywhere. Node (>= 23.6) runs the `.ts` files directly; the server bundles the
web UI with esbuild into `public/dist/` on start. Imports name the `.ts` extension.

- Types first: the JSON API shapes are in `public/lib/types.ts` (shared by UI, server and MCP), the
  in-memory model of a Space in `server/types.ts`. Change them there, not with local copies.
- Erasable syntax only (no `enum`, `namespace`, constructor parameter properties); `import type`
  for types. No `any`, no `@ts-ignore`: data from outside (request bodies, files, GitHub) is
  `unknown` until checked.
- `npm test` = type check (`tsc`) + tests. Run it before you say a change is done.

## Checks that run by themselves

- Claude Code Stop hook (`.claude/hooks/typecheck.sh`): `tsc` when a turn ends; errors come back.
- Git hooks in `.githooks/` (set up by `npm install`): pre-commit runs `tsc`, pre-push `npm test`.
  Don't bypass them with `--no-verify`; fix the cause.

## Working here

- Commit or push only when asked; commit as the GitHub no-reply address
  (`9465001+fedor57@users.noreply.github.com`). This repo is public: no family names, emails or
  task content in code, tests, docs or commit messages. `data/` (config, Spaces) is git-ignored.
- The live server is the launchd agent `dodo.server` running `server/server.ts` from this checkout.
  After a change: `launchctl kickstart -k gui/$(id -u)/dodo.server`, then check
  `~/Library/Logs/dodo-server.log`.
