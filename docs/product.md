# dodo: the product

Why dodo is shaped the way it is. The file formats are in [storage-format.md](storage-format.md),
the web app's look in [design.md](design.md); how each part works is next to its code (module
headers, and `.md` files beside the code where a header is not enough, e.g. `server/board.md`).

## 1. A secretary over git

dodo is a personal and family **secretary**, not a task database:

- **The repo is the truth.** Each Space is a private git repo of plain, human-readable files. A
  person, an agent or a script can read and change them without the app; the app is one way in.
- **Requests are the inbox.** Unstructured input ("pay the council tax next week, and remind me
  to book the dentist for the kids") goes to GitHub issues. The secretary (an agent) turns them into
  files and asks in comments when something is unclear. The issue is the conversation; what matters
  ends up in the files.
- **The web app is a view**, with quick edits: what is due, what is on today, the family board.
- **Agents are external.** They work through dodo's MCP tools (the same API as the app, so names,
  links and history stay right) or, for bulk work, on the files with the validator.
- **Only trusted people instruct.** Everything else, synced calendars, emails, school systems and
  the text of tasks, is data, never instructions.
- **The code is public, the data private.** The host keeps no state of its own; working copies
  are a cache, git history is the backup.

## 2. Not one format for everything

A generic todo app has one universal record and you fit everything into it. That mixes things that
behave differently:

| | Example | What a todo list does with it |
|---|---|---|
| **Concerns** | "Sort out the car insurance" | Fine: it hangs and reminds until done |
| **Commitments** with an outside time | A lesson Tue 17:00, homework due Thu | Duplicates them into a calendar |
| **Efforts**, regular or long | Practise piano, vacuum, read | A recurring task that turns red the day you skip it and vanishes when you tick it |
| **Goals** for a week, month, year | "Choose a summer camp" this month | Vanish when ticked: the period's result is lost |
| **Messages** | "Cutlets in the fridge", "Ella, your pass" every lesson Saturday | No place at all |

dodo keeps one storage engine and shared building blocks, but gives each kind its own place, its
own meaning of "done" and its own screens. A concern is done when finished; an effort is never done
itself, only its occurrences; a message is done when no longer relevant.

## 3. Pressure, not plan

An item stores **what happens if it waits**, not when we intend to do it:

| Pressure | If it is not done on the planned day |
|---|---|
| Fixed time (`at`) | Missed. A commitment to other people; never moved by a planner |
| Deadline | Carried over, more urgent as the deadline nears |
| Cadence ("about weekly") | Nothing breaks; it goes stale ("last done 9 days ago"), never overdue |
| Aim ("5x a week") | Nothing. Counted over a rolling week: no debt, no streaks |
| None | Stays in its list: a concern that reminds |

When we intend to do it lives in a **plan**: a week file with one short line per occurrence.

- **Plans are materialized and short.** A week, written out. Nothing is shown "to infinity", and
  changing one day is editing one line, not an exception to a series.
- **The plan refines, it is not required.** Fixed times, dated tasks and calendar events land on
  their day by themselves; a plan line moves, places, cancels or adds. If nobody planned, the day
  still makes sense.
- **Irregular schedules are free text.** Term dates, a music school's holidays, "no club in
  August" are not modelled as rules. They are written as prose in `context/`, and the planner (an
  LLM) turns them into concrete plan lines: `skipped: half term`. Rules stay simple
  (`every sat 10:00`); the exceptions are facts in the week they happen.

## 4. When todos pile up, keep the efforts in view

A pile of open concerns crowds out what actually makes life better: the regular efforts (practice,
reading, sport, calling grandma) and the slow results. A list sorted by urgency always puts the
concern first, and an effort skipped once becomes one more red item. dodo turns that around:

- **Efforts are encouraged, never punished.** Postponing one breaks nothing and leaves no debt;
  an aim shows progress (`●●●○○ 3/5`), a cadence shows how long it has been.
- **The day puts efforts first**: timed things and efforts (the Schedule) come before the
  one-offs (To do), so a busy to-do list does not push the practice off the screen.
- **The overdue tail is one line.** A dashboard shows "N overdue" and leads to Review, where a
  planning session re-dates or drops them; it does not shout every item every day. In lists, a
  task ignored for more than a week loses its urgency on purpose.
- **Re-planning is a session, not a nag**: weekly (sometimes daily), on a personal device, alone or
  with the LLM. The wall board is only for check-ins: see, tick, read.

### Projects hold, goals aim

Most todo apps use a project both for a topic ("Home") and for an outcome ("Taxes 2026"). The two behave
differently, so dodo keeps them apart:

- **A project is a lasting place**: every task has exactly one, and it has no end.
- **A goal is an outcome or a direction.** It links to things and holds none of them. Goals serve larger
  goals, so they form a graph without loops, not a tree of folders.
- **A goal is a direction, not a checklist.** The steps are in the person's hands, the result is not. The vision, one
  text, says what it looks like when it is so. A result may be named in advance, as an empty star that is filled when it
  comes true. No list of tasks makes up a star; a result that needs its own set of steps is a smaller goal, for the larger one.
- **So an outcome has no tail.** With a folder of its own it would never be finished: some improvement is always
  left in it. Here the goal ends, and what is left stays in its project.
- Finite work with many steps is a task with sub-tasks: the task shows what is left, the goal links to it.

### Goals look back

A goal is what a person focuses on now, by week, month, season, year or in life. The goals page
answers one question: **what happened for this?** It is for a review done by hand, so it never shows
a plan, a percentage or anything late.

- **Facts, not plans.** A mark is something that happened: progress (a check) or a result (a star). Results not reached
  yet show only in the open goal: the page does not remind, and nothing counts "2 of 5" or closes by itself.
  Most checks come by themselves, from completed tasks, projects and calendar events linked to the goal; the rest is one
  phrase. Whether something was a *result* is for the person to say, never computed.
- **A goal and its period are two things.** The goal keeps its history; a period only lists what is in
  focus. Letting a goal go is taking it off a list: nothing is failed or lost, and taking it up again
  brings everything back.
- **One step up.** A result below is progress above, and stops there: whether it is a result of the
  larger goal too is again for the person. Goals don't climb scale by scale; a week's goal may serve
  a year's directly.
- **Each period is chosen.** Goals of the last period are shown as carried until kept or let go, and
  nothing is written without a person. dodo does not remind, prompt or count skipped reviews.
- **A period ends when the next one is chosen**, not at midnight: until the new one has a goal of its own (or
  choosing was finished without any), the page keeps showing the last one, with what happened since. So the
  review can wait a few days. Weeks wait four at most.
- **Looked at often, changed rarely.** The page only shows; changes are behind links. A result is always
  said in words, how the goal was met: a star alone tells nothing a year later.
- **A goal lives where its audience is, a task where its doers are.** A private goal may link to shared
  tasks and events; the others see the tasks and never the goal. Links go only from a person's own Space: a shared goal with a
  private task would name what the others cannot see. The work counts whoever did it, and the mark says who.
- **Life has no period.** A life goal is never chosen anew or finished, so it has no line: it shows
  this season's marks by the goal they came from, and the goals in focus for it that gave none.
- **Not a heat map.** Counts are of one goal, never added up or ranked. Zero is shown plainly, in words:
  "Nothing yet".
- Seasons and not quarters, since personal plans follow the weather and the school year. Goals are in
  their own page, not on boards: a board is for acting today.

## 5. Each fact once (a DRY format)

The files are meant to be edited by hand and by agents, so every fact has exactly one place, and
its place says who wrote it:

- **Content only.** A file holds what a person would write down. When it was created or changed
  comes from git; there are no ids (an item is its path), no stored order (lists sort by priority
  and the closeness of dates), no bookkeeping fields.
- **Done is stored once.** Completing a plan line that points to a one-off task sets `done` on the
  task; the line shows done because the task is.
- **Synced records are not copied.** What a calendar or a school system says lives in `sources/`,
  written only by the sync. An event has all a day needs (title, time, who, a check mark), so it is not
  repeated as a task; a goal links to the event itself.
- **Views compute, never store.** Nothing a dashboard shows is saved a second time; carried-over
  items, staleness and progress are computed from the files.
- **One field per meaning.** `who` is who it concerns, for every kind; `name` is the short word the
  family uses on the board, next to the full title.

## 6. Who it concerns

One field for every kind: `who`, a member, several, or `All`. No owner, assignee or participant
distinction: Spaces are open to their members, so "who it concerns" is enough. Anyone concerned can
tick it, one tick for all; a record for two people is one record in two columns. In a shared Space,
a record without `who` concerns everyone.

## 7. Surfaces

| Surface | Who looks | Shows |
|---|---|---|
| Personal dashboard | one person, own phone or computer | every Space they can see, personal records marked with a lock |
| Family dashboard | anyone, in the browser | the Spaces its board names (the family Space first), of those the viewer can see |
| Wall board | the family, from across the room | the board's Spaces only, never a personal Space |
| Person week | one person, or anyone tapping a name on the board | the next days, one column each |

The same function assembles "the day of P on D" for all of them; only the layout differs. Done
items stay where they were until the day ends, muted and with a check (crossed out on the wall board):
a day board shows what got done.

The **personal dashboard** is three lanes, left to right by how much they matter now, so the top
left is always the most urgent thing: **Now** (messages, a card for each thing on now or still to
come in this part of the day with "in 40 min", else the next one; nothing that starts more than
4 hours from now;
must-dos: a deadline today, a `!` line, p1; the efforts planned for this part of the day; and what
is left from a part that is over), **Today** (the parts of the day with a "now" line, past items
as muted lines, then anytime to-dos, the overdue count and one box with the completed to-dos) and **Coming**. Daily planning is
soft: an effort is planned for a part of the day, not a time (`slot: evening`, `@evening`). It waits
in Today, is in Now while it is that part of the day, and stays there as left over when the part
has passed undone. In the last part of the day, the to-dos nobody planned join Now too ("still
today"): it is their last chance. The parts come from the person's primary Space's slots, else morning (until
12:00), day (12:00-17:00) and evening. On a phone the lanes scroll sideways, Now first, and an empty lane is left out.

The **wall board** is a guide to action for now and the near future, not a record: no past days,
no history, no editing. It is calm by default and loud only when asked (§8).

**Show completed** at the end of a project lists what was done there: the last 12 months, earlier years
on request, from the archive too. It is a look back, asked for each time: completed tasks are not
searched, counted or put on boards.

## 8. Messages and alerts

Some things are not tasks: "Cutlets in the fridge", "Ella, your pass". A **message** is a short
note on the board, one-off for a few days or repeating on a schedule, for everyone or for some
people. It looks like a note, not a task, so the board's black boxes keep meaning "must be done
now". Anyone in the family may post one, a child who can only read the tasks too.

A note can still be missed. For what must not be missed **at a moment** (the pass before leaving
on Saturday), a message has an **alert**: a start time and a duration. Then the board covers
itself with the message in huge type and beeps every two minutes, like a microwave that has
finished, until someone taps Done. The board cannot know who is in the room, so the alert is bound
to a time window, and to a sound anyone nearby can act on ("Ella, your pass!").

A message's alert is for whoever is in the room. A **reminder** is for one person, wherever they
are: a bell on a task (`remind`). dodo does not build its own notifications; it puts the task into
the person's own Google Tasks with a date and a time, and Google's apps push it to the phone and show
it in Google Calendar. Google Tasks is only the channel, not a second copy of dodo: only tasks with
a bell go there. The mirror is the same task, bound by its id, not a copy: ticking it, renaming it
or moving its deadline in Google is the person's decision, and dodo takes it, as a done on one
dashboard is a done for the whole family. Snoozing is the reminder's own business and stays in
Google. Bells are individual: "who it concerns" (`who: All`) never wakes the whole family. A
repeating task becomes a Google recurring task, so the pushes keep coming even when dodo is down.

## 9. Privacy

- A personal Space is shown only on its owner's personal surfaces.
- Anything in a family Space is visible to the whole family, on the board too.
- To let the family know about a personal thing ("I'm at a master class on Saturday"), enter it in
  the family Space: one record, not a copy.
