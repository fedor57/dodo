# dodo Space storage format (v3: plain YAML, content only)

Status: agreed with the owner and implemented on 2026-11-27. Replaces v2 (Markdown files with frontmatter) and v1 (`projects.json`, `sections.json`, `tasks.json`). Decided along the way: no stored task order (sort by effective priority, then file name), priority as `p1`–`p3`, keep the `projects/` folder.

## Goals

- A person or an agent can read and edit a Space on GitHub without the app, and a hand edit never has to follow a technical format.
- A task file holds **content only**: what a person would write down. Bookkeeping (when a file was created or changed) comes from git.
- **No internal ids.** A task or project is identified by its path. Renames and moves are `git mv` plus a rewrite of the links.
- Concurrent edits: when a merge conflicts, the newer commit wins per file. Conflicts are not a design concern.

## Repository layout

```
space.yaml                 # Space settings, members, order of top-level projects
AGENTS.md                  # instructions for agents
inbox/                     # the Inbox (fixed path)
  project.yaml             # optional: Inbox sections and order
  top-up-savings.yaml      # a task
projects/
  personal/
    project.yaml           # project settings
    README.md              # optional: project description (GitHub shows it on the folder page)
    health/                # child project: a folder with project.yaml
      project.yaml
      dentist.yaml         # a task
      dentist/             # sub-tasks of dentist.yaml (same name, no project.yaml)
        xray.yaml
archive/2026/…             # done tasks and deleted projects, same relative paths
log/2026-11.md             # completed occurrences of recurring tasks
notes/ …                   # later: free Markdown content; the task engine ignores .md files
import/                    # import material, ignored
```

- A folder under `projects/` with `project.yaml` is a **project**; its parent project is the enclosing project folder.
- A folder `X/` next to a task file `X.yaml` holds **sub-tasks** of `X.yaml`.
- Only `.yaml` files are tasks. Everything else (`.md`, other folders) is ignored by the task engine.
- Projects stay under `projects/`, so the repo root is free for other content types next to tasks (`notes/`, `calendar/`, …). Content can also live inside a project folder: anything that is not a `.yaml` task, `project.yaml` or a sub-task folder is ignored by the task engine.

## Dates and times

- Dates: `2026-09-25`. Date and time: `2026-09-25 10:00` (space, no `T`, no seconds).
- Times are local to the Space (`timezone` in `space.yaml`). An item that really needs another zone adds it: `2026-09-25 10:00 Europe/Moscow`.
- dodo writes exactly these forms. When reading it also accepts ISO forms (`2026-09-25T10:00`, `…:00Z`, which is converted to local time).

## Task file

The smallest task:
```yaml
title: School trip - £200
due: 2026-09-25
```

All fields:
```yaml
title: Top up savings
due: 2026-12-20
repeat: every 25th
priority: p2
section: Plan
deadline: 2026-12-31
assignee: Sam
source: https://github.com/you/dodo-personal/issues/12
done: 2026-11-27 17:00
created: 2023-04-02
notes: |
  Call the bank first.
  - [ ] find the account number
  Related: [[projects/money/finance/pay-council-tax]]
comments:
  - Alex, 2026-11-27 15:02: Called, they are waiting for the transfer.
  - Sam, 2026-11-28 09:10: |
      Transferred.
      Second line.
```

| Field | Meaning | Default |
|---|---|---|
| `title` | Task text, one line | from the file name |
| `due` | Date or date + time: when to work on it | none |
| `repeat` | Recurrence as a phrase (`every 25th`, `every mon,wed`, `каждый понедельник`, `every! 3 days`); `due` is the current occurrence | none |
| `priority` | `p1` (red), `p2` (orange), `p3` (blue); `1`/`2`/`3` are read as the same | none |
| `section` | One of the project's `sections` | none |
| `deadline` | Hard date | none |
| `assignee` | Who takes part: a member's name (or email) from `space.yaml`, or a list of them for a shared task (`[Sam, Robin]`). One `done` for all: anyone can complete it; for "each does their own" use sub-tasks | none (in a shared Space: anyone, the family) |
| `source` | Where it came from: a URL, or a word (`Todoist`, `email`) | none |
| `done` | Date + time of completion. Present = completed | absent |
| `created` | Only for items older than their file (see below) | from git |
| `updated` | Only written by imports (see below) | from git |
| `notes` | Free text (Markdown), as a YAML block (`|`) | none |
| `comments` | List of `<author>, <date time>: <text>` (multi-line text with `|`) | none |

- Key order as in the table; empty fields and defaults are omitted. Unknown keys are kept.
- The UI shows the stored priority as the flag colour; urgency from the date is not written to the file.

### created and updated

- By default both come from git: `created` = date of the commit that added the file (following renames), `updated` = date of the last commit that changed it. The server reads them for all files with one `git log` pass when it loads a Space.
- `created:` (a date) is stored only when the item is older than its file by more than 30 days (imported tasks, tasks written down long after the fact). dodo keeps it on later edits, since git cannot know it.
- `updated:` (a date) is stored only by an import, when the item's last change is more than 30 days before the import. dodo drops it the first time it edits the file: from then on git has the newer date.
- A person editing a file by hand never needs to touch either field.

## Project file: `project.yaml`

```yaml
title: Money
color: salmon
sections: [Plan, In progress, Done]
order: [bills, savings]
```

| Field | Meaning | Default |
|---|---|---|
| `title` | Display name | the folder name |
| `color` | Color name | `charcoal` |
| `favorite`, `collapsed` | `true` when set | `false` |
| `sections` | Section names in display order | none |
| `collapsed_sections` | Sections shown collapsed | none |
| `order` | Sub-project folder names in display order (tasks are never ordered by hand) | none |
| `deleted` | Date + time, set when the project was deleted (moved to `archive/`) | absent |

- The description lives in an optional `README.md` next to `project.yaml`.
- `project.yaml` is reserved: a task titled "Project" gets the file name `project-1.yaml`.

## Ordering

Tasks have no stored order: the order follows from what the task says. In every list (a section, a project without sections, the Inbox, the sub-tasks of a task), tasks are grouped by **effective priority**, and alphabetically by file name within a group.

Effective priority = the higher of the stored `priority` and the urgency of the task's **key date**: `deadline` if set, otherwise `due`.


| Key date relative to today | Urgency |
|---|---|
| overdue by up to 7 days, today, tomorrow | p1 |
| in 2–3 days | p2 |
| in 4–7 days | p3 |
| later, none, or overdue by more than 7 days | none |

A task overdue for more than a week was ignored on purpose: it loses its urgency and falls back to its stored priority.

Why the deadline wins: `due` is a plan (when to work on it), `deadline` is a commitment. Plans are what the date views show (Today, Upcoming, a daily summary); the deadline is what should push a task up in a project list. A task with a deadline in 3 days but planned for next month still counts as p2.

There is no drag-to-reorder. Dragging moves a task to another section or project; to push a task up, give it a priority or a date. Date views (Today, Upcoming) sort by date and time, then by the rule above.

Projects have no priority or date, so their order is the one thing kept by hand: `order:` in `space.yaml` lists top-level project folders, `order:` in a `project.yaml` lists its sub-projects. Unlisted projects follow the listed ones alphabetically, so a folder created by hand just appears. Renames and moves update the list; stale names are ignored and dropped on the next write. Sections keep the order of the `sections:` list.

## File names (slugs)

As in v2: from the title when created, rebuilt when the title changes. Cyrillic transliterated (а a … ё e … я ya), other scripts NFKD without accents, lowercase, punctuation dropped, spaces and `_ / -` → `-`, max 60 characters at a word boundary, `task` / `project` when empty, `-2`, `-3` … when taken in the folder. Reserved: `project`, `readme`, `index` → `-1`. Example: `Купить молоко!` → `kupit-moloko.yaml`.

## Identity and links

- A task's identity is its path without `.yaml`: `projects/personal/health/dentist`. A project's identity is its folder. The Inbox is `inbox`.
- Links in notes, comments and any Markdown file: `[[projects/personal/health/dentist]]`, optionally `[[…|label]]`.
- Rename / move / archive = one commit: `git mv` the file with its sub-task folder (or the project folder), rewrite every `[[old/path…]]` in the repo, and for a project update the `order` list of its parent.

## Completion, recurrence, archive

- Complete: set `done` (also on open sub-tasks).
- Recurring: move `due` to the next occurrence, don't set `done`, append `- 2026-11-27 17:00 [[projects/money/pay-rent]] Pay rent` to `log/2026-11.md`.
- Archive: tasks done more than 14 days ago move to `archive/<year>/<same path>` (daily, one commit), with their sub-task folder.
- Delete a project: move it to `archive/<year>/…` with `deleted` set. A permanent delete (`git rm`) only when asked.

## space.yaml

```yaml
name: Alex
color: red
timezone: Europe/London
members:
  - email: alex@example.com
    name: Alex
    role: owner        # owner | editor | viewer
order: [week, month, year, personal, money]
```

## Server engine

- Load: walk `inbox/` and `projects/`, parse every `.yaml` task and `project.yaml`; one `git log --name-status` pass for created / updated dates; build projects, tasks, the sub-task tree.
- Write: a change is a set of file operations (write, move, delete) plus link and `order` rewrites, committed as one commit.
- Serialization is deterministic: key order as in the tables, defaults omitted, block style (`|`) for multi-line text, flow lists only for `sections` and `order`, no JSON-style objects.
- Sync: rebase; on conflict the version from the newer commit wins per file.
- The YAML subset (no dependencies) supports scalars, block scalars `|`, block and flow lists, block maps one level deep, comments. A file it cannot read is reported by the validator and skipped by the server.

## Migration

`scripts/migrate-v3.js <space-dir>` converts v2 (`.md` with frontmatter) or v1 (JSON) to v3 in two commits: the renames first (`git mv`, so history follows every file), then the contents (`Migrate to storage v3`):
- `README.md` frontmatter → `project.yaml` (body stays in `README.md` if not empty); task `.md` → `.yaml` with the body as `notes` and `## Comments` as `comments`.
- ISO timestamps → local `YYYY-MM-DD HH:MM`; task `order` numbers dropped, project `order` numbers → `order:` lists; `source: {type: todoist}` → `source: Todoist`; priority `1`/`2`/`3` → `p1`/`p2`/`p3`; assignee email → member name.
- `created` / `updated` are kept only when they are more than 30 days older than git's dates. (A Todoist backup has no creation dates, so imported tasks carry none.)
- Links `[[…]]` keep working: paths don't change.

The Todoist importer writes v3 directly. `done: true` (completed, time unknown) is accepted; dodo reads its time from git.

## Validation (`dodo-validate`, before committing direct edits)

- Every task and `project.yaml` parses; known keys only (unknown ones are a warning); dates, priority, `repeat`, `assignee`, `section` are valid.
- Every folder under `projects/` with tasks has `project.yaml`, or is a sub-task folder of a sibling `.yaml`.
- File names follow the slug rules (warning only).
- Every `[[link]]` resolves to a live or archived item (a warning only: links to deleted or moved-away items stay as history).
- `--fix` rewrites files in canonical form.
