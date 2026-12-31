# dodo: design

dodo's own visual language: calm cool neutrals, one teal brand accent, clear priority and date colors, dense but readable lists. The interaction model follows classic task managers (sidebar, quick add, task rows, detail modal) so it feels familiar.

**Source of truth:** the token block at the top of `public/app.css` (`:root` for light, `[data-theme="dark"]` for dark). Components use only `var(--…)`; no raw colors outside the tokens. The host can override tokens in `custom.css` next to `data/config.json` (not in Space repos: those hold data and Space settings only).

## 1. Brand

- Name: **dodo**, always lowercase.
- Accent: **dodo teal** `#1f7a6c` (light). Used for primary buttons, the Add task control, selected days, links to actions, focus of brand moments. Not used for errors.
- Icon: a white dodo-bird silhouette (round body, big hooked beak, small tail tuft, two legs) on a teal rounded square (radius 15/64). Files: `public/icon.svg` (any size), `public/icons/` (32 px favicon, 180 px Apple touch, 192/512 px PWA, 512 px maskable with the bird scaled to 78% inside the safe zone). Regenerate the PNGs from the SVGs when the icon changes.
- Voice: short, plain English. "Add task", "Today", "Overdue", "Reschedule", "Tell the secretary".

## 2. Color tokens

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#ffffff` | `#191b1e` | main view |
| `--sidebar` | `#f6f7f9` | `#202327` | sidebar |
| `--bg3` | `#f2f4f6` | `#24272b` | detail side panel |
| `--raised` / `--raised2` / `--raised3` | `#ffffff` / `#f9fafb` / `#e9ecef` | `#23262a` / `#2a2d32` / `#34383d` | modals, popovers, secondary buttons |
| `--hover` | `#eceff2` | `#2a2e33` | row / item hover |
| `--selected` / `--selected-text` | `#e2f0ed` / `#155e53` | `#1d3531` / `#84d3c5` | active nav item, filter chip |
| `--text` / `--text2` / `--text3` | `#1c2024` / `#5a6169` / `#939aa2` | `#f1f3f5` / `#c0c6cc` / `#848b93` | primary, secondary, placeholder |
| `--border` / `--border-hover` / `--border-focus` | `#e1e5e9` / `#c6ccd2` / `#a7afb7` | `#353a40` / `#596069` / `#6d757e` | inputs, chips |
| `--divider` | `#eaedf0` | `#2f3338` | between rows |
| `--focus` | `#2e6bd0` | `#6aa4f0` | keyboard focus ring |
| `--accent` | `#1f7a6c` | `#2f9e8b` | brand |
| `--accent-hover` / `--accent-active` | `#196659` / `#135047` | `#38b09b` / `#268574` | |
| `--accent-soft` | `#dcefeb` | `#1d3531` | tints, search highlights |
| `--accent-text` | `#1a6e61` | `#6fcbbb` | accent-colored text on `--bg` (AA) |
| `--btn` / `--btn-hover` / `--btn-active` / `--btn-disabled` | accent shades / `#a9cfc8` | `#23806f` / `#2a917f` / `#1d6e60` / `#24413c` | primary button |
| `--danger` / `--danger-hover` | `#c0392f` / `#a52f26` | `#d6524a` / `#e0645c` | destructive actions |
| `--star` | `#d9980f` | `#f0b93a` | a goal's result (star), nothing else |
| `--scrim` | `rgba(15,20,25,.42)` | `rgba(0,0,0,.55)` | modal backdrop, drawer |
| `--toast-*` | bg `#1f2428`, action `#7fd3c4`, error `#8e2a22` | bg `#34383d`, action `#84d3c5`, error `#7a2620` | toasts |

### Priorities
Semantics: **p1** urgent (red), **p2** high (orange), **p3** medium (blue), **p4** none (grey). The checkbox ring of an **open** task takes the priority color; p1–p3 rings also get the soft fill.

**Done is one mark everywhere: a closed circle in `--done` (dodo teal: `#1f7a6c` / `#2f9e8b`) with a white check.** Priority says how urgent it is to act; once a task is done there is nothing to act on, and a red "done" still reads as urgent. The priority stays in the file and comes back when the task is reopened. A done title is muted (`--text3`), never struck through: struck out reads as cancelled.

| | Light | Dark | Soft light / dark |
|---|---|---|---|
| p1 | `#c8382f` | `#f0645a` | `#fbe2df` / `#4a2522` |
| p2 | `#d97a0b` | `#f2a23e` | `#fcebd3` / `#4a3820` |
| p3 | `#2f6fd6` | `#6ea2f4` | `#e0e9fb` / `#22354f` |
| p4 | `#9aa1a8` | `#8f969d` | `#eef0f2` / `#2a2e33` |

### Task size (S / M / L badge)
One quiet fill, the same for S, M and L, and no hue of its own: every hue in a task row is taken
(priorities, date states), and every other chip in the meta line is colored text with no
background, so the badge is told apart by its fill, not by a color. The three do not differ
visually, on purpose. Catching the eye inside a list is the priority dot's job — size is there to
tell you about an item you are already reading, so a heavy item must not shout over a light one.

| | Light (bg / text) | Dark (bg / text) |
|---|---|---|
| S / M / L | `#eef0f2` / `#5a6169` | `#2a2e33` / `#c0c6cc` |

The badge shares the meta line's 12px / 16px line-height and has horizontal padding only, so a row
with a size is exactly as tall as one without; nothing varies the font size or weight. It carries
no label, in lists or in a task's details: the word (small / medium / large) is only the hover
title. In the details panel the three sit side by side and the unset ones are dimmed, which is the
one place the badges differ — a picker, not a signal.

### Date states (date and deadline chips)
| State | Light | Dark |
|---|---|---|
| overdue | `#c8382f` | `#f0645a` |
| today | `#1d8a4e` | `#4cc47e` |
| tomorrow | `#b4640c` | `#f0a84c` |
| rest of this week | `#2f6fd6` | `#6ea2f4` |
| next week | `#7448c2` | `#ad8af0` |
| later | `--text2` | `--text2` |
| none | `--text3` | `#6d747c` |

The deadline chip uses only overdue (red) or neutral.

### Project palette
Projects store a color **name** (`teal`, `salmon`, …); `shared/model.ts` maps names to dodo's shades. Twenty names: berry_red, red, orange, yellow, olive_green, lime_green, green, mint_green, teal, sky_blue, light_blue, blue, grape, violet, lavender, magenta, salmon, charcoal, grey, taupe.

## 3. Type, spacing, shape

- System font stack (`--font`), monospace `--mono`. Body 13px; task title 14px/21px; meta line 12px/16px; quick-add field 16px semibold; detail title 20px bold; **view title 28px/36px semibold**, letter-spacing −0.01em.
- Spacing steps: 4, 8, 12, 16, 24, 32.
- Radius: badge 4, button/input 6, chip 6–8, list item 6, dialog/popover/card 10–12, pill 1000.
- Elevation: `--shadow1` (popovers), `--shadow3` (modals, FAB).

## 4. Layout

- **Desktop:** sidebar `--sidebar-w` = **264px**, own scroll. Main column max 800px, centered, side padding 56px; sticky 56px top bar (view title fades in on scroll, sync status on the right).
- **Mobile (< 768px):** sidebar becomes a left drawer over a scrim; top bar with menu button and title; 16px side padding; floating 56px round **+** button bottom-right; modals and pickers become bottom sheets; task detail is full screen. Respect safe-area insets.

## 5. Components

- **Sidebar:** avatar + name + theme toggle; "Add" (accent); nav items 34px (Search, Inbox, Today with a day-number calendar icon and red count when overdue, Upcoming, Secretary); Favorites; one group per Space (header links to the Space overview, hover `+` and collapse); project tree with colored `#`, 25px indent per level, hover chevron, counts.
- **Task row:** 10px vertical padding, divider below. Checkbox: 24px hit area, **20px circle, 1.5px ring** in the priority color; hover shows soft fill + check. Title (inline markdown links), one-line description, meta line (size badge, in project and section lists only; date chip with repeat icon, deadline chip with target icon, sub-task count, comment count, assignee; project on the right in cross-project views). Hover actions: edit, date, more. Drag handle on the left in project views. Complete: the circle closes in `--done`, the row fades, toast with Undo.
- **Boards:** a done box or line has the done mark before its title (16px in a box, 14px in a line). It shows a state and is not a button: done / undo is behind the tap. A past entry that was not done is muted too, but has no mark. The wall board strikes done lines through instead (`server/board.md`): teal is grey on E Ink.
- **Goals page:** a dashboard: nothing on it is a field or an icon that changes something; every change is a quiet text link that opens a dialog. One period at a time. Tabs are periods, not scales ("December (2)"), and only those with goals; "Periods…" lists the current and next one of each scale, and Life. Dates stand by the title only where the name does not tell them: weeks and winter. Few goals, meant to be looked at: titles 20px, marks 24px, space between them and no dividers. A goal has a line only when it has a mark in the period; under it its results in words (the last three), else the latest progress.
- **Goal marks:** progress is the done mark, a result a filled star in `--star`, as tall as the circle; a note is a small grey dot, only in the history. A result not reached yet is the same star, empty, only in the open goal. The words in the app are Vision, Result, Progress and Note.
- **Goal line:** the period from its first day to its last, linear, no labels; a small tick is today, after it the line is dashed. Each mark stands where it happened. More than three circles that would cover each other become a stack: three overlapping circles, from four on with the number in the last. Stars are never hidden in one. All marks before the period are one stack before the line. Size and color never depend on a number; nothing is red or overdue.
- **Goals and other Spaces:** in a task or project of a shared Space, the person's own goals have a small lock ("Only you see this goal"), in the property, the chips and the menu. In a goal, what is linked from another Space says so in faint text ("in Family"), and a mark by someone else has their name.
- **Linking a goal:** one small button per kind, "+ Project", "+ Task", "+ Event" (only where there is a calendar), each with its own list to search. Events: the next ones first, then the past ones; a repeating one is one row.
- **An open goal:** 680px dialog (full screen on mobile) with an address of its own. From the top: title, what it is for, Vision, Results, the line, progress and history, links. In Results a tap on an empty star opens the form as reached, a tap on the text opens it as it is; "Not yet" empties a star. "Record progress…" opens the form, laid out as the record it becomes: mark, text, button; kinds and date under it. A star is never one tap: the form asks "How was it met?" and wants words, also when a task's mark is made a result. Editing a record is the same form in its place.
- **Group header:** 14px bold, collapse chevron in the left gutter, optional count and an accent text action ("Reschedule").
- **Requests are private:** each person sees only the requests they wrote, also in a shared Space, and their assistant gets only those. The Space selector says where the tasks go, with "shared" or "only you" next to each name.
- **Settings:** the gear in the sidebar header; tabs Calendars, Task reminders, Secretary AI. Each tab: one sentence on what it gives, a status line with a dot, one main action; server details folded away. Setup lives here, never on the pages that use it (they link here while something is not connected).
- **Addresses:** a dialog that shows one item has an address of its own: `#/task/…`, `#/goal/…`, `#/event/…` (`?day=` for one occurrence), `#/message/…`, each with the Space and the path. Opening it adds a history entry: Back closes it, Forward opens it again; closing it (X, Esc, Cancel, a tap outside) goes back to what is under it, also over several dialogs. Previous / next and a rename keep the entry. New kinds of item dialogs call `setAddress` (`ui/address.ts`). Forms and pickers have none.
- **Installed app:** on a computer the top strip goes across the window, above dialogs, with Back, Forward and Copy link (the address in view). In Chrome and Edge it can be the title bar itself (window controls overlay: the small arrow in the title bar turns it on), then in the theme color. In a browser tab and on phones there are no such buttons.
- **Add dialog:** 560px modal (bottom sheet on mobile) with two tabs, **Task** and **Secretary**; text moves along when you switch. The app's + opens the tab used last (on the Secretary page: Secretary; "Add task" in a list: Task). It stays open for the next item; what was added is listed at the bottom with links, a request with its live status, a failure with Edit. No toast.
- **Task tab:** one 16px field; recognized tokens (date, `#project`, `/section`, `p1–p4`, `{deadline}`) get a grey rounded highlight; chips below for Date, Deadline, Priority (each with × to clear); footer with project picker, Add task. Enter adds; Esc or × asks before discarding.
- **Date picker:** 280px popover: natural-language input with live preview; quick options (Today, Tomorrow, This weekend, Next week, No date) with colored icons and weekday on the right; two-month Monday-first calendar (today in accent, selected filled accent, dot under days with tasks); footer Time input and Repeat menu.
- **Project picker:** search field, Spaces as small headers, indented project tree with sections, check on the current one, arrow keys + Enter.
- **Task detail:** 860px modal: header with breadcrumb, prev/next, more, close; main column (checkbox + editable title, markdown description that turns into a textarea on click, sub-tasks, comments with an auto-growing comment box); 290px side panel (`--bg3`) with Space, Project, Date, Deadline, Priority, the S / M / L badges (no label: the letters speak for themselves; the lit one clears), Assignee, Source, History. Assignee is a row of member toggles (several can be on); the row chip shows "Sam, Robin" or "Sam +2".
- **Dialogs:** 16/20px padding, 16px title, fields with 12px semibold labels, right-aligned buttons (secondary + primary or danger).
- **Toast:** bottom-left (above the FAB on mobile), dark surface, accent action button, auto-dismiss after 5s.
- **Badges** (issue state): pill, soft fill: new = p3, in progress = p2, needs you = p1.

## 6. Themes

`system` (default) / `light` / `dark`, cycled from the sidebar header; stored in `localStorage` (`dodo-theme`) and applied before first paint. Browser `theme-color` follows the system scheme.
