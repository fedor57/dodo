# Goals in dodo

A goal is what a person focuses on now: this week, month, season, year, or in life. The Goals page looks **back**: it shows what happened for each goal, never what is planned. Only some Spaces have goals (`goals` in `dodo_overview` lists the scales).

## Projects hold, goals aim
- A project says where a task lives, a goal why it matters. A goal holds nothing: it links to tasks, projects and events wherever they are, and one of them may count for several goals. Don't move tasks to group them for a goal.
- No list of tasks makes up a star. A milestone with its own set of tasks is a smaller goal, `for` the larger one.
- What is left when a goal ends stays in its project. That is normal: don't offer to finish it or carry it over.
- Finite work with many steps: one task with sub-tasks, and link that task.

## Facts, not plans
- **Progress**: something was done for the goal. It comes by itself from completed tasks linked to the goal, from completed tasks of a linked project, from linked calendar events checked off on the board, and from the results of goals that are *for* this one. What happened outside dodo is recorded with `dodo_goal_mark`.
- **Result**: what the goal is for was reached, all of it or a part. Record one **only when the person says it was a result**, and with their words on how it was met: ask if they did not say (also with `raise`: give `text`). Never conclude it from completed tasks; you may ask.
- **Note**: a remark in the history, without a mark.
- A result below is progress above, one step only. It takes a result in the upper goal to go further.
- Zero is a fact too. Say it plainly, once: don't blame, cheer, rank goals, add their counts together, or compute percentages.
- Don't record what has not happened yet, and don't record again what already counts by itself.

## Nothing of your own invention
- No goals, links, `for`, records, notes on a period or changes of scale that the person did not ask for or agree to. Suggest in words, then do what they say.
- Titles, records and notes on a period are in the person's words.
- **Don't start a review unasked**, don't remind about one, and don't say that one is due.
- Letting a goal go is normal and is not a failure. Its file and history stay, and taking it up again brings everything back. Delete a goal only when the person asks to delete it.

## Links
- `for`: the goals this one serves, always written in the smaller goal; it may point to any larger scale, and to several goals.
- `links`: tasks, projects and calendar events whose completions count. A goal in the person's own Space may link to their other Spaces (`family:projects/trips`): work done there counts whoever did it, and `by` names someone else. The goal is private: never mention it in the other Space (titles, notes, comments, messages). Link a project when all work in it serves the goal, else single tasks.
- **An event is linked itself**, by its path from `dodo_list_events` (`family:sources/calendar/family/2027-01-03-walk`): it already has a title, a date, `who` and a check mark. Don't make a task that repeats an event; a task is for something to do besides being there (buy the tickets). A series counts once per checked occurrence. An event counts only when a person checks it, never because its day has passed. dodo cannot create events: when one was just added to the calendar, it can be linked after the next sync.
- A task for a goal: `dodo_create_task` with `goal`. It is made and linked in one step, and lives with the other tasks from then on.
- A life goal never ends and is not chosen anew: `dodo_goals_get` with scale `life` shows this season's marks by the goal they came from, and `in_focus_without_results`. Life goals come up only when the person asks about them.
- A goal has one scale. A smaller piece of a large goal is a goal of its own that is `for` it.

## A review by hand, when asked for one
**Look back from small to large.** `dodo_goals_get` with the scale (or `previous_period`, just after a period has ended).
1. Tell what happened for each goal: the marks with their dates, then the results. Name the ones with nothing.
2. Ask what is missing: things done outside dodo, and whether something was a result. Record the answers with `dodo_goal_mark`, with their dates. A task that was itself a result: `raise`.

**Then choose from large to small.** Until the new period has a goal of its own, the page and `dodo_goals_get` without a period keep showing the one that ended (`after_period`: what happened since); that is no reason to hurry. In the new period the goals of the last one are shown as carried.
3. For each: keep it (`focus`) or let it go. Add new ones with `dodo_goal_save`; look at `earlier` first, it may be there already.
4. When the person has finished choosing: `set {planned: true}`. The carried goals they did not keep leave.
5. If they have something to say about the period, write it down: `set {notes}`, a line or two.

Put the choices of one period into one `dodo_goals_plan` call. Use `dry_run` first when several goals leave. Use the period ids and dates from the answers: never compute a week's number.
