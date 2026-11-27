# Todoist backup format and import notes (generic)

A Todoist automatic backup (Settings → Backups) is a zip with a CSV "template" export (CSV "template" export), one file per project:

```
Inbox [6Xxxxxxxxxxxxxxx].csv
Work [6Yyyyyyyyyyyyyyy].csv
...
```
One file per project. The bracketed part is the Todoist project id.

## CSV structure

- UTF-8 **with BOM**, comma-separated, RFC 4180 quoting (fields can contain newlines and `""`).
- Line 1 header:
  `TYPE,CONTENT,DESCRIPTION,ICON,IS_COLLAPSED,PRIORITY,INDENT,AUTHOR,RESPONSIBLE,DATE,DATE_LANG,TIMEZONE,DURATION,DURATION_UNIT,DEADLINE,DEADLINE_LANG,REMINDER_TYPE,REMINDER_OFFSET,REMINDER_DATE,REMINDER_DATE_LANG`
- Line 2: `meta,view_style=list,...` (project view style: `list` or `board`).
- Blank rows (all commas) separate sections; skip them.
- Row order = display order.

### Row types (`TYPE`)
| TYPE | Meaning | Fields used |
|---|---|---|
| `task` | a task | CONTENT (title, may contain markdown links and inline `@label`), DESCRIPTION, PRIORITY, INDENT, DATE, DATE_LANG, DEADLINE |
| `section` | a section header; following tasks belong to it until the next section | CONTENT = name, IS_COLLAPSED (`True`/`False`) |
| `note` | a comment on the **preceding task** | CONTENT = comment text; DATE holds the comment's timestamp (ISO, UTC) |
| `project_note` | a comment on the project itself | CONTENT, DATE = timestamp |
| `meta` | project settings | CONTENT = `view_style=list` |

### Field details
- **PRIORITY** uses the UI numbering: `1` = p1 (red, highest) … `4` = p4 (no priority). (Verified against the app: a CSV `4` shows as P4.)
- **INDENT**: 1 = top-level task, 2 = subtask of the closest previous task with indent 1, and so on. 
- **DATE**: the *human date string*, not an ISO date: `20 Nov`, `5 May 2027`, `every 25th`, `every 1 years`, `every Dec 1`. `DATE_LANG` is the language of that string (e.g. `en`).
  - No year means the date relative to the export (2026; past dates are overdue, not next year).
  - Recurring strings start with `every`. **The current occurrence date is not in the CSV.** It has to be taken from the live app or the API (the private import notes have them for this user).
- **DEADLINE**: ISO date, e.g. `2026-09-05`.
- **AUTHOR** like `Name (user id)`: ignore. RESPONSIBLE, DURATION, REMINDER_*: empty / ignore.
- **TIMEZONE**: the account's time zone, e.g. `Europe/London`.

## What the CSV does NOT contain
- **Project hierarchy, colors, order and favorites**: capture separately (the private import folder has `todoist-projects-tree.json` for this user).
- Completed tasks and history.
- Current dates of recurring tasks (see above).
- Labels as entities (they appear only inline in titles, e.g. `@later`).

## Import mapping (suggested)
| CSV | dodo |
|---|---|
| file name `Name [id].csv` | project `{id, name}` + parent/color/order/favorite from a captured projects tree |
| `section` row | section `{id: generated, name, projectId, order, collapsed: IS_COLLAPSED=="True"}` |
| `task` row | task `{content: CONTENT, description: DESCRIPTION, projectId, sectionId, parentId (from INDENT), order (row order), priority, due, deadline: DEADLINE}` |
| DATE `20 Nov` | `due: {date: "2026-11-20", string: "20 Nov", recurring: false}` |
| DATE `every 25th` | `due: {date: <current date from the live app>, string: "every 25th", recurring: true}` |
| `note` row | append to the previous task's `comments: [{text, postedAt}]` (or to the description under a `---` line if comments aren't supported) |
| `project_note` | project `description` |

Then apply any changes made after the backup (for this user: `import/todoist/delta-2026-11-27.md` in the data repo).

## A better source, if needed
A Todoist **API token** (Settings → Integrations → Developer; it works on the free plan too) lets a script pull the full current state as JSON from `https://api.todoist.com/api/v1/sync` with `sync_token=*` and `resource_types=["all"]`: real due dates, recurrence, hierarchy, colors, comments, completed info. If the user is willing to paste a token into a local `.env` file (not into chat), that's the most accurate import.
