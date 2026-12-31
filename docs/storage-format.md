# dodo Space storage format (v3: plain YAML, content only)

The files of a Space repo, for people and agents who edit them without the app. Why the format is
this way (content only, each fact once): [product.md](product.md) §5. v3 since 2026-11-27; routines,
plans, messages, calendar sources and goals were added in December 2026 without a version change (files
without them read as before).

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
plan/2026-12-W1.yaml       # a week: day lines and goals in focus; also plan/2026-12.yaml, plan/2026.yaml
goals/learn-the-songs.yaml # a goal, one file each (optional)
messages/cutlets.yaml      # a message for the family board, one file each
boards/family.yaml         # a board: a view over Spaces (optional)
sources/calendar/<cal>/    # calendar events, written only by the calendar sync
context/                   # free Markdown for the planner: timetables, term dates, holidays
archive/2026/…             # done tasks and deleted projects, same relative paths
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

All fields of a one-off task:
```yaml
title: Top up savings
who: Sam
due: 2026-12-20
repeat: every 25th
priority: p2
section: Plan
deadline: 2026-12-31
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
| `title` | The item's short name, usually 2-3 words ("Dentist Sam"); details go in `notes` | from the file name |
| `name` | What the family calls it, 1-2 words (≤ 30 characters), shown on boxes and the board instead of the title; written by a person or the agent, never overwritten | none |
| `who` | Who it concerns: a member's name (or email) from `space.yaml`, a list (`[Sam, Robin]`), or `All`. One `done` for all: anyone concerned can complete it; for "each does their own" use sub-tasks. `assignee` (older files) is read as `who` | none (in a shared Space: everyone) |
| `at` | Fixed time (see Routines) | none |
| `due` | Date or date + time: when to work on it | none |
| `repeat` | Recurrence as a phrase (`every 25th`, `every mon,wed`, `каждый понедельник`, `every! 3 days`); `due` is the current occurrence | none |
| `cadence`, `aim`, `days`, `slot`, `effort`, `rotate`, `until` | Routine fields (see Routines); `effort` and `until` also on one-offs | none |
| `priority` | `p1` (red), `p2` (orange), `p3` (blue); `1`/`2`/`3` are read as the same | none |
| `size` | How much work the whole thing is, by eye: `S`, `M` or `L` (`small` / `medium` / `large` are read as the same). Not a duration: that is `effort`, the length of one go. Set by hand on itemized work in one list, so a person can see what is cheap; nothing counts or sorts by it, and nothing asks for it | none |
| `section` | One of the project's `sections` | none |
| `deadline` | Hard date | none |
| `remind` | Who gets a push on their phone, through their own Google Tasks (see Reminders): members' names, one by one. There is no `All`: `who: All` never wakes the whole family | none |
| `remind_at` | When the push comes: `"HH:MM"` on the planned day, or `"YYYY-MM-DD HH:MM"` | see Reminders |
| `google` | Written only by the reminders sync: each person's Google Tasks mirror, `{Alex: <Google task id>}` | none |
| `source` | Where it came from: a URL, a word (`Todoist`, `email`) | none |
| `done` | Date + time of completion. Present = completed | absent |
| `created` | Only for items older than their file (see below) | from git |
| `updated` | Only written by imports (see below) | from git |
| `notes` | Free text (Markdown), as a YAML block (`|`) | none |
| `comments` | List of `<author>, <date time>: <text>` (multi-line text with `|`) | none |
| `ticks` | Completed occurrences of a task with `repeat` (see Completion): `<the due it had>: <when it was done>`, oldest first; the last key of the file | none |

- Key order as in the table; empty fields and defaults are omitted. Unknown keys are kept.
- `size` shows as a small grey badge in project and section lists (and on sub-tasks in a task's
  details), nowhere else; `effort` takes its place on a row that has both.
- The UI shows the stored priority as the flag colour; urgency from the date is not written to the file.

### Routines: a pressure instead of a plan

A task stores **what happens if it waits**, at most one of: a fixed time `at`, a `deadline`, a soft
interval `cadence`, a weekly `aim`, or nothing (a concern). With a recurring `at`, a `cadence` or an
`aim` it is a **routine**: never done itself, only its occurrences, which are lines in plan files.

| Field | Meaning | Example |
|---|---|---|
| `at` | Fixed time, a commitment: a date-time, or a recurrence phrase with a time. Missed if not done; never moved by the planner | `2026-12-03 10:00`, `every tue 17:00`, `every 1st 9:30` |
| `cadence` | About how often. Not done in time = stale ("last done 9 days ago"), never overdue | `weekly`, `4 days`, `2 weeks` |
| `aim` | Target per week, a count or a time, counted over the last 7 days | `5x/week`, `3h/week` |
| `days` | Preferred weekdays | `[mon, wed, fri]`, `weekdays`, `weekends`, `daily` |
| `slot` | Preferred slot of the day (named in `space.yaml`) | `evening` |
| `effort` | Expected length of one go; sizes its box | `30m`, `1h30m` |
| `rotate` | With several people in `who`: take turns | `weekly` |
| `until` | The last date; after it the item stops landing on days | `2027-07-15` |

```yaml
# projects/music/piano-practice.yaml          an aim
title: Piano practice
who: Ella
aim: 5x/week
effort: 30m
slot: evening
```

```yaml
# projects/home/vacuum.yaml                   a cadence, taking turns
title: Vacuum the flat
who: [Max, Ella]
rotate: weekly
cadence: weekly
days: [sat, sun]
```

`due` and `repeat` keep working: a dated task lands on its day by itself.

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

## Plan files: `plan/<period>.yaml`

One file per period, kept forever: they are the history. Day lines are only in week files, in a Space
with `plan: week`.

**A period is named by its last day** ("when is it done"):

| Period | File name | Which days |
|---|---|---|
| week | `2027-01-W1` | Monday to Sunday; the month of its Sunday, numbered by that month's Sundays (4 or 5). 28 Dec 2026 - 3 Jan 2027 is `2027-01-W1` |
| month | `2027-01` | the calendar month |
| season | `2027-winter` | Dec-Feb `winter`, Mar-May `spring`, Jun-Aug `summer`, Sep-Nov `autumn`; the year of its last month |
| year | `2027` | the calendar year |
| life | `life` | never ends |

Names do not sort by time across kinds. ISO weeks (`2026-W49`, before December 2026) are not read any
more: `scripts/migrate-week-ids.ts` renames them.

```yaml
# plan/2026-12-W1.yaml
status: planned
note: Grandma stays Fri-Sun.
mon:
  - music/piano-practice @evening done 18:40 40m
  - home/groceries +Alex skipped: delivery tomorrow
tue:
  - music/piano-lesson @17:00 !
fri:
  - Buy a cake for Grandma +Sam
  - Grandma arrives @18:00 ! -- train from York
```

A **day line** is one short string:

```
<what> [@slot | @HH:MM] [+person ...] [effort] [!] [done HH:MM | skipped[: reason]] [-- note]
```

- `<what>`: a path from the Space root without `projects/` (`music/piano-practice`, `inbox/x`,
  `messages/x`, `sources/…`), or free text for a one-day thing that needs no file.
- `@evening` / `@17:30`: placement; none = sometime that day. `+Sam`: who, when it differs from the
  item's `who` or picks one of several. `45m`: effort (planned, or actual once done). `!`: a key
  item, shown black on the board.
- `done 18:40`, `skipped: half term`: the outcome; none = not done. `skipped` written ahead of time
  cancels an occurrence.
- A line only changes what lands by itself: fixed times, dated tasks and calendar events are not
  copied into plans. A line on another day of this or next week moves the item there.
- Done is stored once: completing a line that points to a one-off task sets `done` on the task; the
  line gets `done` itself only for routines, messages, sources and free text.

A line dodo cannot read is kept as written; when dodo next writes the file it moves the line into
`comments` with the reason.

**Goals in focus**, in any period, in a Space with `goals`:

```yaml
# plan/2027-02.yaml
planned: 2027-02-01                     # the choosing is finished
goals: [learn-the-songs, new-site]      # file names in goals/, in order
review: Two songs are enough for now.   # notes on the period
```

Until a period has `planned`, the app also shows the goals of the last period of that kind that has
any (for weeks: at most four weeks back), marked as carried. That is computed, never written.
`plan/life.yaml` holds only `goals`.

## Goal files: `goals/<name>.yaml`

One file per goal, flat, named after its title. A goal says *what*; the plan files say *when* it is
in focus. Why goals work this way: [product.md](product.md) §4.

```yaml
# goals/learn-the-songs.yaml
title: Learn the songs
vision: We play the whole set without the sheets.   # one text; optional
for: [play-in-a-band]                   # goals this one serves, by file name; no loops
links: ["[[projects/music/songs]]", "[[projects/music/buy-strings]]"]
results:
  - 2027-01-10 21:00 ★ First five songs ready
  - 2027-01-12 18:00 ★ [[projects/music/first-gig]] First gig
  - ☆ A recording we like
progress:
  - 2027-01-04 19:30 ✓ Agreed the set list
comments:
  - Alex, 2027-01-06 10:10: The third song may be too fast
```

- `vision`: what it looks like when it is so.
- `results`: what the goal aims for. `★` is reached, with the date and maybe the time it happened; `☆` is named in
  advance, without a date. When it comes true it gets its date and becomes `★`. Texts of open results differ
  from each other: they are found by them.
- `progress`: what was done, a `✓` with its date. Only what a person wrote down; the rest is computed.
- `comments` are thoughts, as in tasks, and never count.
- A mark that begins with the link of a task or an event stands in place of its own mark of the same day.
- **Computed marks are never written.** Progress also comes from: completed tasks that are linked or
  are in a linked project (also archived, repeating ones from their `ticks`, routines from day lines); linked calendar events,
  a mark per `done` day line, of a series also those of its moved occurrences; and
  results of goals that are `for` this one, one step up and no further. One item is one mark, however
  many links lead to it. They count from the goal's first day: the start of its first period,
  or the day it was made, if earlier.
- **Links to calendar events**: `"[[sources/calendar/family/2027-01-03-walk|Walk]]"`, with the title as last seen,
  since the calendar can delete an event. Then its marks stay. A renamed or moved event keeps its links.
- **Links to other Spaces**: a goal in a Space of one person may link to tasks, projects and events of the other
  Spaces that person is in: `"[[family:projects/trips|Trips]]"`, the Space's id and the path, then the title
  as last seen (shown only when the task cannot be read). What anybody does there is progress. In a Space of
  several people such a link is ignored. Nothing is written to the other Space; a rename, a move or archiving there
  rewrites the link in a commit of its own, unless it was made outside dodo.
- A goal has no scale, status or done date: its scale is that of the latest period that names it.
- Renaming a goal rewrites `for` and the `goals:` lists; renaming, moving or archiving a task or
  project rewrites `links`. Deleting a goal takes it out of both.

## Messages: `messages/<name>.yaml`

Short notes for the family board, one file each, in a Space that has a board or is shown on one.

```yaml
# messages/cutlets.yaml                        a one-off
title: Cutlets in the fridge
at: 2026-12-04 18:05
until: 2026-12-06
by: Sam
```

```yaml
# messages/ella-pass.yaml                      repeating, with an alert
title: Ella, your pass!
who: Ella
at: every sat 07:00-10:00
until: 2027-07-15
alert: 07:45 30m
by: Sam
notes: Music school Saturdays only: see context/music-school.md
```

| Field | One-off | Repeating |
|---|---|---|
| `at` | shown from this date (and time); `HH:MM-HH:MM` limits it to that day's hours | the days and the window, like a routine's `at` (no window: all day) |
| `until` | shown until then (a date: to the end of that day); none: until the end of the `at` day, or until removed when there is no `at` | the rule stops after that date |
| `who` | the people it is for (their board columns); none or `All`: everyone | |
| `alert` | `HH:MM` and a duration (`30m`, `1h`; default 30 minutes): from then, on a day it shows and until done, the board covers its page with it and beeps every 2 minutes | |
| `by`, `notes` | who posted it; context (for the planner: which days apply) | |

- Dismissed ("no longer relevant"): a one-off file is removed; a repeating message gets a line in
  that week's plan, `messages/ella-pass done 07:42`, so it is gone for the day only.
- Days are planned like any `at`: the planner writes `messages/ella-pass skipped: half term`; a
  line on another day adds that day (`@HH:MM` moves the start).
- A one-off whose time has passed is removed at the next change of messages.

## Boards: `boards/<name>.yaml`

A board is a view over Spaces: one flow for whoever looks, or a column per member of its Space
(and All). A board names the Spaces it shows (pull); a Space does not know which boards show it.
dodo only reads these files: a person or an agent writes them.

```yaml
# boards/home.yaml in the family Space
title: Home                  # default: the Space's name (family), "My board" (personal)
view: family                 # family | personal; default: family in a shared Space, else personal
spaces: [study, sam]         # Space ids (config ids); its own Space is always first.
                             # default: its own Space (family) or `all` (personal): every Space
                             # the viewer can see
```

- A Space without board files has one built-in board, `board`: a family board of itself in a
  shared Space, everything the viewer can see in a personal one.
- Referred to as `<space>/<name>`, or `<space>` for its first board (by name).
- A person's **primary Space** is the one they are the only member of. Its `space.yaml` may list
  their boards in sidebar order (`boards: [mine, family/home]`: a name alone is a board of the
  primary Space). The first is their default. Without a list: their own board, then the board of
  each shared Space not named on another family board.
- A viewer sees only the Spaces of a board they can see. A wall board (`boards` in the server
  config: device, token, `board: <space>/<name>`) shows only the shared Spaces of its board.
- A Space named on another Space's family board has no Plan of its own: it is in that Space's.

## Calendar events: `sources/calendar/<calendar>/<name>.yaml`

Written only by the calendar sync, one file per event or recurring series, kept from two weeks ago
to half a year ahead (the rest stays in git). People and agents own `name` and `who`; the sync keeps
them and any key it does not write.

```yaml
id: family:3h8k…                # the calendar's event id: a repeated sync updates in place
title: Tennis club
name: Tennis
who: Max
start: 2026-09-29 17:00
end: 2026-09-29 18:00
repeat: FREQ=WEEKLY;BYDAY=TU    # the calendar's own rule
except: [2026-10-06]            # moved or cancelled occurrences (a moved one is its own file)
url: https://…
```

A copy of an event file (two files with one `id`) loses the id: the first file by name keeps it,
the copy is rewritten without one and the sync leaves it alone.

## Reminders: `remind`, `remind_at`, `google`

dodo sends no notifications. A task with `remind: [Alex]` is mirrored into Alex's own Google Tasks
(once they connected their account in the app) with a date and a time: Google pushes it to the phone
and shows it in Google Calendar. When the push comes, the first rule that applies:

1. `remind_at` with a date and time;
2. `due` with a time;
3. `remind_at` with a time only, on the `due` day;
4. the start of the task's `slot` on the `due` day (`slots_weekend` at weekends), if the slot has a time;
5. the person's default: 09:00 on weekdays, 10:00 at weekends;
6. with no `due`, on the `deadline` day (at `remind_at`'s time or the default). To be reminded earlier, set `due`.

No date at all: no reminder. A repeating task is a Google recurring task (`every! …` and repeats
Google has no rule for: one occurrence at a time).

```yaml
title: Pay rent
due: 2026-12-25
repeat: every 25th
remind: [Alex, Sam]
remind_at: "08:30"
google:              # written by the sync: the link to each mirror
  Alex: dGFzaz…
  Sam: c2VyaW…
```

`google` is the link, by identity: it moves with the file, so a renamed or moved task keeps its
mirrors. A copy (two tasks with one id) loses it: the first task by path keeps the id, the copy
gets mirrors of its own. Ticking, renaming or moving the deadline in Google changes the task;
deleting the Google task removes that person from `remind`; a time moved in Google is a snooze and
stays there.

## context/

Free Markdown, any structure, for the planner: a school's term dates, a music school's timetable
with its holidays, "no club in August". Irregular schedules are not modelled as rules; the planner
reads these files and writes the exceptions into plan files.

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

From the title when created, rebuilt when the title changes. Cyrillic transliterated (а a … ё e … я ya), other scripts NFKD without accents, lowercase, punctuation dropped, spaces and `_ / -` → `-`, max 60 characters at a word boundary, `task` / `project` when empty, `-2`, `-3` … when taken in the folder. Reserved: `project`, `readme`, `index` → `-1`. Example: `Купить молоко!` → `kupit-moloko.yaml`.

## Identity and links

- A task's identity is its path without `.yaml`: `projects/personal/health/dentist`. A project's identity is its folder. The Inbox is `inbox`.
- Links in notes, comments and any Markdown file: `[[projects/personal/health/dentist]]`, optionally `[[…|label]]`.
- Rename / move / archive = one commit: `git mv` the file with its sub-task folder (or the project folder), rewrite every `[[old/path…]]` in the repo, and for a project update the `order` list of its parent.

## Completion, recurrence, archive

- Complete: set `done` (also on open sub-tasks).
- Recurring (`repeat` + `due`): move `due` (and `deadline` with it) to the next occurrence, don't set `done`, and add a tick for the occurrence that was done:

  ```yaml
  title: Water the plants
  due: 2027-01-04
  repeat: every mon
  ticks:
    2026-12-21: 2026-12-21 11:08
    2026-12-28: 2026-12-29 09:10
  ```

  A tick is one fact, `<the due it had>: <when it was done>` (the occurrence with its time when it has one). It is a map, so an occurrence cannot be ticked twice, and a person may add or remove a line by hand. The ticks move, are renamed and archived with the task, and stay when `repeat` is removed; a duplicate does not get them.
- Undo of an occurrence removes its tick. `due` and `deadline` go back only when it was the latest one; for an earlier one the dates stay.
- The last occurrence (the next would be past `until`) sets `done` and gets its tick too.
- Routines (`at`, `cadence`, `aim`) have no ticks: their `done` lines are in the week plans.
- Archive: tasks done more than 14 days ago move to `archive/<year>/<same path>` (daily, one commit), with their sub-task folder. **Nothing is ever removed from the archive**: it is the history a project's completed list and the marks of goals are read from.
- The archive is read only when asked (`server/archive.ts`), by a range of completion dates: only the years and the project path needed.
- Renaming or moving a project moves `archive/*/<its old path>` too, in the same commit. Where the new path is taken in the archive, the folders are merged; a file with a taken name gets the next free one.
- Reopen an archived task: it returns to its project (to the Inbox when the project is gone), under a free name, and links to it are rewritten.
- Delete a project: its done tasks go to the years they were done in, the rest to `archive/<year>/<same path>` with `deleted` set, merged with what is archived there already. A permanent delete (`git rm`) only when asked.

## space.yaml

```yaml
name: Family
color: teal
timezone: Europe/London
plan: week             # off (default) | week: plan files with day lines
goals: [week, month, season, year]  # the scales in use; absent: no goals. Life is always possible
boards: [mine, family/home]  # primary Space only: the person's boards, in sidebar order
slots:                 # named parts of a day, for `slot` and `@slot` (none: morning, day, evening)
  morning: 07:00-08:15
  after-school: 15:30-18:00
  evening: 18:00-21:00
slots_weekend:         # Saturday and Sunday, when they differ
  morning: 09:00-12:00
members:
  - email: alex@example.com
    name: Alex
    role: owner        # owner | editor | viewer
    githubLogin: alex  # optional: matches their GitHub comments to them
order: [home, money]
```

- `viewer`s read everything; they can post messages and change their own, nothing else.

## Server engine

- Load: walk `inbox/` and `projects/`, parse every `.yaml` task and `project.yaml`; one `git log --name-status` pass for created / updated dates; build projects, tasks, the sub-task tree.
- Write: a change is a set of file operations (write, move, delete) plus link and `order` rewrites, committed as one commit.
- Serialization is deterministic: key order as in the tables, defaults omitted, block style (`|`) for multi-line text, flow lists only for `sections` and `order`, no JSON-style objects.
- Sync: rebase; on conflict the version from the newer commit wins per file.
- The YAML subset (no dependencies) supports scalars, block scalars `|`, block and flow lists, block maps one level deep, comments. A file it cannot read is reported by the validator and skipped by the server.

## Importing from Todoist

`scripts/import-todoist.ts` writes these files directly from a Todoist backup ([scripts/todoist-backup-format.md](../scripts/todoist-backup-format.md)). A backup has no creation dates, so imported tasks carry none; `created` / `updated` are written only when the backup is more than 30 days old. `done: true` (completed, time unknown) is accepted; dodo reads its time from git.

## Validation (`dodo-validate`, before committing direct edits)

- Every task and `project.yaml` parses; known keys only (unknown ones are a warning); dates, priority, `repeat`, `who`, `section` are valid.
- Every folder under `projects/` with tasks has `project.yaml`, or is a sub-task folder of a sibling `.yaml`.
- File names follow the slug rules (warning only).
- Plan files are named by a period; goal names in `goals:` and `for` exist, and `for` has no loops.
- Every `[[link]]` resolves to a live or archived item (a warning only: links to deleted or moved-away items stay as history).
- `--fix` rewrites files in canonical form.
