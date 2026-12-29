# dodo: docs

Safe for the **public** code repo: no personal data. How each part works is documented next to its
code: module headers, and `.md` files beside the code where a header is not enough.

| File | What |
|---|---|
| [product.md](product.md) | The product: a secretary over git, the kinds of records, pressure instead of plans, efforts over piles, goals, each fact once, who it concerns, surfaces, messages and alerts, privacy |
| [storage-format.md](storage-format.md) | The files of a Space repo: tasks and routines, projects, plans, goals, messages, calendar events, `context/`, `space.yaml`, ordering, links, validation |
| [design.md](design.md) | The web app's design system: tokens, icon, components |
| [../server/board.md](../server/board.md) | The wall board: pages, fitting, signals, alerts, staying up to date |
| [../deploy/README.md](../deploy/README.md), [../deploy/board.md](../deploy/board.md) | Hosting on a Mac behind Cloudflare; setting up a wall board |
| [../scripts/todoist-backup-format.md](../scripts/todoist-backup-format.md) | Todoist's backup format and how the import maps it |

`docs/local/` is git-ignored: old build specs and ideas not built yet, kept on the owner's machine.
