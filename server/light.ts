// The wall boards' frontlights (deploy/board.md, Frontlight): a touch on a board (the boardTouch event) turns
// its light on, and it goes off some minutes after the last touch. Configured on its own (config
// `lights`) and reached only through the event: the board code does not know about it, and its
// failures (the device away, ADB off) only reach the log. A web page cannot reach a Boox frontlight, and SELinux
// keeps apps (Fully Kiosk included) from its sysfs files, so this server sets them over ADB:
// wireless debugging, paired once with this machine. Two files, both 0-32:
//   onyx_bl_br   brightness (0: off)
//   onyx_bl_ct   colour temperature (0: cold, blue; 32: warm, red)
import { execFile } from 'node:child_process';
import type { Events } from './events.ts';
import type { LightConfig } from './types.ts';

const DIR = '/sys/class/backlight';
const level = (v: number | undefined, dflt: number): number =>
  (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(32, Math.round(v))) : dflt);

function adb(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => execFile('adb', args, { timeout: 15000 }, (err, out, errOut) =>
    (err ? reject(new Error(String(errOut || err.message).trim())) : resolve(String(out)))));
}

interface State { timer: NodeJS.Timeout | null; queue: Promise<void>; failing: boolean }

/** The frontlights of the boards, by board name; their state is kept in memory only. */
export class Lights {
  private states = new Map<string, State>();
  private readonly configs: LightConfig[];
  constructor(configs: LightConfig[]) { this.configs = configs; }

  /** Follow the touches of the boards that have a light. */
  listen(events: Events): void {
    events.on('boardTouch', ({ board }) => {
      const cfg = this.configs.find(c => c.board === board);
      if (cfg) this.tap(board, cfg);
    });
  }

  /** A tap on a board: light on until `minutes` after this tap. Set again even when it should be on
   * already: it may have been turned off on the device meanwhile. */
  tap(board: string, cfg: LightConfig): void {
    let s = this.states.get(board);
    if (!s) this.states.set(board, s = { timer: null, queue: Promise.resolve(), failing: false });
    const st = s;
    if (st.timer) clearTimeout(st.timer);
    st.timer = setTimeout(() => { st.timer = null; this.set(board, st, cfg, false); }, (cfg.minutes ?? 5) * 60_000);
    this.set(board, st, cfg, true);
  }

  /** Writes run one after another; a failure is logged once, until a write works again. */
  private set(board: string, s: State, cfg: LightConfig, on: boolean): void {
    const br = `${DIR}/onyx_bl_br/brightness`, ct = `${DIR}/onyx_bl_ct/brightness`;
    const cmd = on ? `echo ${level(cfg.warmth, 22)} > ${ct}; echo ${level(cfg.brightness, 20)} > ${br}` : `echo 0 > ${br}`;
    s.queue = s.queue.then(() => shell(cfg.device, cmd)).then(() => {
      if (s.failing) console.log(`board ${board} light: ADB works again`);
      s.failing = false;
    }, (e: unknown) => {
      if (!s.failing) console.error(`board ${board} light: ${e instanceof Error ? e.message : String(e)}`);
      s.failing = true;
    });
  }
}

/** The board's addresses in an `adb mdns services` listing. Wireless debugging announces
 * "<instance>\t_adb-tls-connect._tcp\t<ip:port>", where the instance is the first part of the
 * device name; plain ADB over TCP (`adb tcpip 5555`) announces the instance without its last
 * "-suffix", with "_adb._tcp". */
export function addresses(listing: string, device: string): { tls?: string; tcp?: string } {
  const instance = device.split('.')[0] ?? device;
  const base = instance.replace(/-[^-]+$/, '');
  const find = (name: string, type: string): string | undefined => {
    const cols = listing.split('\n').map(l => l.trim().split(/\s+/)).find(c => c[0] === name && c[1]?.startsWith(type));
    return cols?.[2];
  };
  return { tls: find(instance, '_adb-tls-connect.'), tcp: find(base, '_adb._tcp') };
}

/** Runs a shell command on the device (its mDNS name, as `adb devices` lists it). When that fails:
 * - wireless debugging changed its port: connect to the address the name has now and run it there;
 * - wireless debugging is off (Android turns it off whenever Wi-Fi drops, e.g. a router reboot) but
 *   plain ADB on port 5555 still answers: turn wireless debugging on over 5555 and run it there.
 * Port 5555 does not survive a reboot of the board (deploy/board.md, Frontlight). */
async function shell(device: string, cmd: string): Promise<void> {
  try {
    await adb(['-s', device, 'shell', cmd]);
    return;
  } catch (e) {
    const { tls, tcp } = addresses(await adb(['mdns', 'services']).catch(() => ''), device);
    const addr = tls ?? tcp;
    if (!addr) throw e;
    await adb(['connect', addr]);
    if (!tls) {
      await adb(['-s', addr, 'shell', 'settings put global adb_wifi_enabled 1']);
      console.log(`light ${device}: wireless debugging was off; turned it on over ${addr}`);
    }
    await adb(['-s', addr, 'shell', cmd]);
  }
}
