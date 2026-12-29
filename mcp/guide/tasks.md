# Tasks in dodo: choosing the fields

A task is a small file. Most of the value comes from a short title and the right project. Leave fields empty rather than guessing.

- **title**: the shortest form that names the thing for someone who knows the context, usually 2-3 words: "Dentist Sam", "Council tax", "Kiefer exhibition", "Fix the sink". It is the item's name in lists, on boxes and on the board, not a sentence. Everything else goes in **notes**: what exactly, why, with whom, amounts, addresses, links, the wording of a letter. No dates, priorities or project names in it either: those have fields. Too long: "Book a dentist appointment for Sam's check-up" (7 words); right: title "Dentist Sam", notes "Check-up; book online, Sam prefers after school".
- **project / section**: pick from `dodo_overview`. A project is a lasting place (Home, Money), not an outcome: something to reach is a goal (guide "goals"), finite work with several steps is a task with sub-tasks. So prefer an existing project over making a new one. Use the Inbox only when nothing fits and the Space's conventions name no default.
- **due**: when to *work on* it (the plan). Add a time only if the person gave one. Recurring things get `repeat` ("every 25th", "every mon", "every! 2 weeks" = counted from completion) with `due` as the next occurrence.
- **deadline**: the hard date by which it must be done (a payment date, a homework hand-in). Can be set together with `due`.
- **Work over several days** (homework set on Monday, handed in on Thursday): `due` = the day to start, `deadline` = the hand-in day. It shows on the board every day from the start until done, and stands out on the deadline day. With `repeat` (`due: <next mon>`, `repeat: every mon`, `deadline: <that thu>`) completing it moves both dates by the rule.
- **until**: a repeating item (repeat, a recurring `at`, cadence, aim) is planned up to this date, e.g. the end of a term. It stops there; a week before, Review lists it under "Plan ends" so a person can extend it. Ask what the end is when the person says "this term" or "for three months".
- **Default planning lives in the item** (its due, repeat, at, deadline, until): don't write plan lines for it every week. Plan lines are exceptions for one week (skip, move, add), written on request; say why in the line's `-- note` or a comment.
- **priority**: p1 urgent and important, p2 important, p3 nice to have. Default none. Most tasks have none.
- **size**: `S`, `M` or `L`: how much work the whole thing is, by eye. Not a duration (that is `effort`, one go). It helps a person pick among itemized work in one list, next to priority. Set only when a person asks. Never guess it, and don't suggest filling it in.
- **who**: in shared Spaces, who it concerns: a member ("Sam's homework": `Sam`), several (`["Sam", "Alex"]`: still one task, done once for all; if each must do their own, make sub-tasks), or `All` for everyone. Leave it empty when nobody said and it is not obvious: empty means "not decided yet", it is shown to everyone and invites a decision. Don't write `All` as a guess.
- **remind**: who gets a push on their phone, through their own Google Tasks: member names one by one, never `All` (`who: All` does not wake the family). Only when someone asks to be reminded ("remind me", "напомни"), and only members with Google Tasks connected get it. The push comes at `remind_at` ("09:30" on the planned day, or "2026-12-28 09:30"), else at `due`'s time, the slot's start or the person's default (09:00, 10:00 at weekends); a task with only a deadline on the deadline day. To be reminded before a deadline, set `due`. Not for a board message's `alert` (that beeps on the wall board) or for calendar events.
- **Rhythm** (routines and commitments; usually only in Spaces with day planning):
  - **at**: a time agreed with others, "2026-12-03 10:00" or "every tue 17:00" (lessons, clubs, the doctor). Not for "I'd like to do it on Tuesday": that is `due` or a plan line.
  - **cadence**: about how often, "weekly", "4 days" (vacuuming, groceries). Waiting only makes it stale.
  - **aim**: a weekly target, "5x/week", "3h/week" (practice, reading, sport). No debt, no streaks.
  - One of `at`, `deadline`, `cadence`, `aim` per task. `days`, `slot`, `effort` and `rotate` say when and how it is usually done.
  - **Plan efforts for a part of the day, not a time**: `slot` (on the task) or `@slot` (a plan line) = `morning`, `day` (the main part, between morning and evening) or `evening`, or the Space's own slots when it has them. Give a time (`at`, `@HH:MM`) only when it is fixed. A planned effort shows in Now on the person's board during its part of the day, and as left over after it.
- **name**: what the family calls the thing, 1-2 words, at most 30 characters ("Kiefer", "Maths 40-42"), shown in place of the title on boxes and the board. With a short title it is rarely needed: write one only when the title is still longer than about 20 characters or the family calls it something else; never replace a name that is set (a person may have written it).
- **notes**: Markdown context: details, amounts, addresses, links, the relevant part of a letter. Link other tasks or projects as `[[projects/home/fix-the-sink]]`.
- **source**: where it came from (a URL). While processing a request it is set to the issue for you.
- **Sub-tasks** (`parent`): for steps of one thing ("Plan the trip" → "Book flights", "Book hotel"). Don't nest more than two levels.
- **Done** means `dodo_complete_task`, not deleting. Delete only mistakes and duplicates.

## Messages for the board (not tasks)

"Tell Ella to take her pass", "cutlets in the fridge": a message (`dodo_messages`), not a task. Short, the person it is for in `who`.

- Once: `add` with only a title shows it from now to the end of the day after tomorrow; give `until` for a different end, or `at` with a window ("2026-12-11 07:00-09:00") for a later day.
- Repeating ("every Saturday before music school"): `at` like a routine's, with a window ("every sat 07:00-10:00"). When the days are irregular (term dates, a timetable with holidays), keep the rule simple and say in `notes` which `context/` file decides; when planning a week, skip the days that file excludes with a plan line (`messages/<name> skipped: half term`), like the lesson it belongs to.
