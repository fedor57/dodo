# Setting up a wall board

A wall board is an E Ink tablet in kiosk mode showing `/board`. How the board works:
[server/board.md](../server/board.md).

## Device

- Tested on an Onyx Boox Max Lumi 2: 13.3" E Ink, 2200 × 1650, touch, Android 11. Landscape, without
  its cover, held by picture-hanging strips (Velcro-style, so it comes off), the cable along the
  hinge side.
- **Power:** permanently plugged in (a 5 V USB charger, USB-C), with the Boox setting **Preserve
  Battery (charge to 80%)**: the battery sits near 80% and the device runs from the charger.
- **Browser:** Fully Kiosk Browser in kiosk mode, start URL `https://<host>/board?token=…`. Boox app
  optimisation for it: Normal or Regal refresh mode. Fully **PLUS** is needed for the alert beep:
  Settings → Advanced Web Settings → **Enable JavaScript Interface**; keep the media volume up.

## Access

1. `npm run board-token -- --board <space>/<board> --name kitchen` makes a device token: the token
   goes to a private file (never print it), only its SHA-256 into `boards` in `data/config.json`.
2. In Cloudflare Access, bypass `/board` (and its sub-paths) for the site: the token is the board's
   sign-in. The board works the same without a tunnel; the device stays at home either way.
3. Open `/board?token=…` once on the device. The token moves into a cookie for `/board` only and
   leaves the address. It can read what the board shows, mark today's entries done and dismiss
   messages, nothing else.

## Config

`boards[]` in `data/config.json`:

| Key | |
|---|---|
| `name`, `board`, `sha256` | the device, the board it shows (`<space>/<board name>` from `boards/` in that Space, or `<space>` for its first board; [Boards](../docs/storage-format.md#boards)), the token's hash. Only shared Spaces of that board show; older configs have `space` instead of `board` |
| `kinds` | `{ "<space id>": "school" }`: the left band of that Space's boxes (school / home / personal) |
| `weather` | `{ "latitude": …, "longitude": … }` |
| `night` | quiet hours, `"22:00-06:30"` by default |
| `layout`, `scale` | `"columns"` (default) or `"split"`; `scale` (split only): text size in the cells, 1-1.6, default 1.33 |

## Frontlight (optional)

A touch turns the frontlight on, warm, and it goes off a few minutes after the last touch. Nothing
on the device lets a page or an app set the light (Onyx keeps its settings and sysfs files from
apps), so the server sets it over ADB on the local network:

1. Boox Developer options (Fully can open them) → **Wireless debugging** on, and **Disable adb
   authorization timeout** on.
2. Pair the server's machine once: `adb pair <ip:port> <code>`.
3. Config, top level: `lights: [{ "board": "<board name>", "device": "<mDNS name from adb devices>",
   "brightness": 24, "warmth": 22, "minutes": 5 }]`. The server reconnects by the mDNS name when the
   port changes.

4. Open plain ADB on port 5555 too: `adb -s <device> tcpip 5555`.

Android turns wireless debugging off whenever Wi-Fi drops (a router reboot). Pairing survives, and
so does port 5555: at the next tap the server connects there, turns wireless debugging on again
(`settings put global adb_wifi_enabled 1`) and logs it. 5555 only accepts computers the board has
authorized.

A reboot of the board closes 5555 too (Boox does not let ADB set `persist.adb.tcp.port`), and the
light stops following taps; the server log says so. Then, on the board: wireless debugging on; from
the server's machine: step 4 again. `adb mdns services` shows what the board announces:
`_adb-tls-connect` is wireless debugging, `_adb._tcp …:5555` the plain port.

## Check

- `/board` shows the family day; a tap on a name opens their week.
- After a deploy the page reloads within 30 s; with the server stopped, a reload shows the last
  board marked "Offline, retrying" (once the service worker is installed by one good load).
