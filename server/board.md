# The wall board: how it works

`server/board.ts` (rendering), `server/http/board.ts` (routes, token, the worker), `server/light.ts`
(frontlight), `server/weather.ts`. Setting up a device: [deploy/board.md](../deploy/board.md). Why
the board is shaped this way: [docs/product.md](../docs/product.md) §7-§8.

The board is the family dashboard at wall size, on an E Ink screen (2200 × 1650, black and white),
read from across the room. It is a guide to action for now and the next days: no past days, no
history, no editing.

## Pages

- **The family day** (`/board`): All, then a column per member of the board's Space (in
  `space.yaml` order). Each column is one flow, top to bottom: messages, today's Schedule boxes,
  today's To do boxes, then **Tomorrow** (lines with times) and **Coming up** (the days after:
  weekday, no times). The days come from `shared/day.ts`, as on the web dashboards; the board's
  Spaces are those its board file names (`board` in the config: `<space>/<name>`, docs/storage-format.md
  Boards), only the shared ones: a personal Space never shows.
- **A week** (`/board/week?person=…`, or everyone's without `person`): a tap on a name or on All,
  or on any empty area of that column (everything but the boxes and lines with details).
  A tap on anything there but an item, on any day, goes back to the family day; so do 3 minutes
  without a touch.
- **The night screen** in the quiet hours (`night`, default 22:00-06:30): the date and the first
  items of the coming morning, nothing to ghost. A tap anywhere wakes the full board for 5 minutes, and
  every tap starts the 5 minutes again. Automatic loads carry `?auto=1` and do not wake it; the wake
  is kept in the server's memory. An alert wakes it too.

Two **layouts** (`layout` in the board config): `columns` (default) has a header with the date and
the weather, and the columns side by side. `split` is for reading from further away: no header;
All keeps the full height in the first column, beginning with a date box and a weather box; the
members share the next columns, two cells each; text inside the cells is `scale` times larger (CSS
`zoom`, default 1.33). Boxes are only as tall as their text there, and when a cell is short the
Tomorrow and Coming up lines go before today's boxes. Its week has six days in two rows (today
first, with a "← Name" chip that is the way back), each day headed by its weather.

## Fitting: never scroll

Sizes are design pixels (1 rem = 10 px of 2200 × 1650). Everything is measured before it is drawn,
and what does not fit is cut in a fixed order (`fitFlow`, `fitBand`): Tomorrow beyond 6 lines and
Coming up beyond 8 become "+N more"; done boxes shrink to half; Coming up, then Tomorrow, down to
2 lines; then the last boxes go behind "+N more"; then the rest of the lines. At most two messages
per column, then "+N messages". A box's height follows its effort: half (≤ 20 min), standard,
big (> 1 h).

## Signals, without colour

| Signal | Drawn as |
|---|---|
| Kind of Space (left band) | school: diagonal stripes; home: dots; personal/other: solid black (`kinds` in the config) |
| Must today (deadline today or tomorrow morning, or a `!` line) | black box, white text: the board's one loud signal |
| Carried over | hatched fill, "from Mon" |
| Days in a text | the weekday within a week of today, else the date ("until 5 Jan"); a deadline 1-8 weeks away: "due in 2 weeks" (its details add the date) |
| Stale cadence | "last done N days ago", no fill change |
| Aim | `●●●○○ 3/5` this week |
| Timed | the time on its own line, "17:00–18:00" |
| Done today | stays in place: dashed border, struck through, grey |
| Message | grey paper, a speech-bubble corner, a black strip "Alex → Ella" or "→ All", larger text |

Pure black on white, one grey for done items, system sans-serif at 600-900, no animations or soft
greys for text: E Ink ghosts and blurs everything else. Titles show `name` when it is set.

## Taps

A tap on a box or a line opens its details (full title, who, time, notes, link) with the check
circle (done / undo, today only) before the title and Close away from it; it closes by itself after
a minute. Boxes have no circle of their own: it took width, and a passing child could tick by
accident. Done and dismiss are form posts that redirect back; commits from the board have no person,
only `Via: Board <name>`. A touch also tells the server (`POST /board/touch`, at most every 30 s),
which turns the frontlight on (`server/light.ts`, over ADB: nothing on the device can reach it).

A week opens and closes, and the night screen wakes, when the finger lifts, even if it slid a little (the browser gives no click then), and
the name (or the back or wake button) turns black at once: E Ink and the load are slow enough to look like a missed tap. A page ignores such taps
in its first second, so a double tap does not go there and back. A page
a tap asked for does not wait for the git pull; the next tag check brings what the pull found.

## Alerts

A message with `alert` (e.g. `07:45 30m`) is called out for that window, on a day it shows and
until done: a modal over the whole page with the from/to strip, the text as large as it fits (20 rem
for a few words down to 8 rem for a sentence) and one Done button. The page beeps on load and every
2 minutes (three 2 kHz beeps, `/board/beep.wav`, served without the token because Fully's player
sends no cookie) through Fully Kiosk's `fully.playSound`, else an `<audio>`; each beep also counts
as a touch, so the frontlight comes on. The modal takes a title, a strip and a form, so tasks and
events can use it later.

## Staying up to date, and staying up

- **Changes.** Every 30 s the page asks `GET /board/tag?u=<its address>`: a hash of that page as it
  would render now (nonce left out). A commit to any of the board's Spaces, a message window opening
  or closing, the weather, the date and the night screen all change it. The page carries its own
  tag and reloads when they differ, but not while a detail is open or within 20 s of a touch. A
  timed reload (30 minutes) is the fallback.
- **Loads the page starts** (the change reload, the timed one, the return from a week) first probe
  the address with a HEAD request and go only when the server answers as the board (`x-dodo-board`
  header); otherwise the page stays, marked "Offline, retrying", and probes every minute.
- **Loads the page does not start** (Fully reloading when the Wi-Fi reconnects after a router
  reboot, a restart of the app) cannot be probed. Once one landed on Cloudflare's error page during
  a 90 s outage and stayed there, with no script to come back. So a **service worker**
  (`/board/sw.js`, scope `/board`) sits under every page load: it keeps the last good page and
  serves it, marked offline, when the network, the tunnel or the server fails; the tag check then
  clears the mark or reloads. The server logs when a board comes back from such a page.
- Without JS, a `<noscript>` meta refresh.

## Weather

Open-Meteo (free, no key) for the board's location, fetched at most every 30 minutes and kept in
memory: the temperature now, the day's range, the hour rain starts, the daily sky for the week
view. The sky is drawn as black line icons (`SKY_SVG`): emoji clouds are white on white on E Ink. If
the fetch fails, the board renders without it.
