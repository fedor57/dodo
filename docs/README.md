# dodo: docs for the build

Reference material for building **dodo**, a small self-hosted task manager and personal secretary. Collected on 2026-11-27.
This folder is safe for the **public** code repo: it contains no personal data.

| File | What |
|---|---|
| [requirements.md](requirements.md) | Concept (personal secretary: repos = truth, issues = inbox, web = view), Spaces, repos, issue workflow, agent, concurrency, hosting, API, MVP features, family/school use case, risks, open questions |
| [design.md](design.md) | dodo's design system: tokens (color, type, spacing), icon, components (sidebar, task row, quick add, pickers, task detail, mobile) |
| [todoist-backup-format.md](todoist-backup-format.md) | Todoist CSV backup format, what's missing from it, import mapping |
| [drafts/recur.js](drafts/recur.js) | Original draft of the EN/RU date parser. Superseded by `public/lib/dates.js` (fixes: time no longer swallows trailing spaces or counts as a recurrence interval). |

Personal material (the backup zip, screenshots of real tasks, project tree, changes since the backup) is in `../_private/`, which is git-ignored here and is meant to go into the private data repo as `import/todoist/`.
