# Tasks in dodo: choosing the fields

A task is a small file. Most of the value comes from a clear title and the right project. Leave fields empty rather than guessing.

- **title**: one line that starts with a verb and is specific: "Book dentist for Sam", not "Dentist". No dates, priorities or project names in it: those have fields.
- **project / section**: pick from `dodo_overview`. Prefer an existing project over making a new one. Use the Inbox only when nothing fits and the Space's conventions name no default.
- **due**: when to *work on* it (the plan). Add a time only if the person gave one. Recurring things get `repeat` ("every 25th", "every mon", "every! 2 weeks" = counted from completion) with `due` as the next occurrence.
- **deadline**: the hard date by which it must be done (a payment date, a homework hand-in). Can be set together with `due`.
- **priority**: p1 urgent and important, p2 important, p3 nice to have. Default none. Most tasks have none.
- **assignee**: in shared Spaces, the member who should do it, if the person said so or it is obvious ("Sam's homework"). Several people for an event or joint chore ("dentist, Sam and me": `["Sam", "Alex"]`); it is still one task, done once for all. If each must do their own, make sub-tasks with one assignee each. Unassigned means anyone in the family.
- **notes**: Markdown context: details, amounts, addresses, links, the relevant part of a letter. Link other tasks or projects as `[[projects/home/fix-the-sink]]`.
- **source**: where it came from (a URL). While processing a request it is set to the issue for you.
- **Sub-tasks** (`parent`): for steps of one thing ("Plan the trip" → "Book flights", "Book hotel"). Don't nest more than two levels.
- **Done** means `dodo_complete_task`, not deleting. Delete only mistakes and duplicates.
