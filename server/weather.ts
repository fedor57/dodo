// Weather for the wall board (docs/board.md §6): Open-Meteo (free, no key), fetched at most every
// 30 minutes per place and kept in memory. A failed fetch gives null: the board renders without it.

export interface WeatherNow {
  /** °C, rounded */
  temp: number;
  max: number;
  min: number;
  /** the sky now as an emoji (☀️ ⛅ ☁️ 🌫️ 🌦️ 🌧️ 🌨️ ⛈️, 🌙 for a clear night), or null */
  sky: string | null;
  /** "HH:MM" of the first hour of rain today from now on, "now", or null */
  rainFrom: string | null;
  /** local "HH:MM" of the fetch */
  updated: string;
  /** today and the next days: the day's sky (its weather code), max and min */
  days: DayWeather[];
}
export interface DayWeather { date: string; sky: string | null; max: number; min: number }

interface Answer {
  current?: { temperature_2m?: unknown; weather_code?: unknown; is_day?: unknown; time?: unknown };
  hourly?: { time?: unknown; precipitation?: unknown; precipitation_probability?: unknown };
  daily?: { time?: unknown; weather_code?: unknown; temperature_2m_max?: unknown; temperature_2m_min?: unknown };
}

const nums = (v: unknown): number[] => (Array.isArray(v) ? v.map(Number) : []);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/** An emoji for a WMO weather code (Open-Meteo's weather_code); null for an unknown one. */
export function skyOf(code: number, day: boolean): string | null {
  if (code <= 1) return day ? '☀️' : '🌙';
  if (code === 2) return day ? '⛅' : '☁️';
  if (code === 3) return '☁️';
  if (code === 45 || code === 48) return '🌫️';
  if (code >= 51 && code <= 57) return '🌦️';
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return '🌧️';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return '🌨️';
  if (code >= 95 && code <= 99) return '⛈️';
  return null;
}

/** The interesting part of an Open-Meteo answer (exported for tests). `now`: local "YYYY-MM-DDTHH:MM". */
export function readWeather(a: Answer, now: string): WeatherNow | null {
  const temp = Number(a.current?.temperature_2m);
  const max = nums(a.daily?.temperature_2m_max)[0], min = nums(a.daily?.temperature_2m_min)[0];
  if (!Number.isFinite(temp) || max === undefined || min === undefined) return null;
  const times = strs(a.hourly?.time), mm = nums(a.hourly?.precipitation), prob = nums(a.hourly?.precipitation_probability);
  const hour = now.slice(0, 13), day = now.slice(0, 10);
  let rainFrom: string | null = null;
  for (let i = 0; i < times.length; i++) {
    const t = times[i]!;
    if (t.slice(0, 13) < hour || t.slice(0, 10) !== day) continue;
    if ((mm[i] ?? 0) >= 0.2 || (prob[i] ?? 0) >= 60) { rainFrom = t.slice(0, 13) === hour ? 'now' : t.slice(11, 16); break; }
  }
  const code = a.current?.weather_code;
  const sky = typeof code === 'number' && Number.isFinite(code) ? skyOf(code, a.current?.is_day !== 0) : null;
  const dates = strs(a.daily?.time), codes = Array.isArray(a.daily?.weather_code) ? a.daily.weather_code : [];
  const maxs = nums(a.daily?.temperature_2m_max), mins = nums(a.daily?.temperature_2m_min);
  const days: DayWeather[] = dates.flatMap((date, i) => {
    const hi = maxs[i], lo = mins[i], wc: unknown = codes[i];
    return hi !== undefined && lo !== undefined && Number.isFinite(hi) && Number.isFinite(lo)
      ? [{ date, sky: typeof wc === 'number' ? skyOf(wc, true) : null, max: Math.round(hi), min: Math.round(lo) }] : [];
  });
  return { temp: Math.round(temp), max: Math.round(max), min: Math.round(min), sky, rainFrom, updated: now.slice(11, 16), days };
}

export class Weather {
  private cache = new Map<string, { at: number; value: WeatherNow | null; pending?: Promise<WeatherNow | null> }>();

  /** The weather at a place; waits at most `waitMs` for a fetch (else the last known value). */
  async get(latitude: number, longitude: number, timezone: string, nowLocal: string, waitMs = 2500): Promise<WeatherNow | null> {
    const key = `${latitude},${longitude}`;
    const c = this.cache.get(key);
    if (c && (Date.now() - c.at < 30 * 60000 || c.pending)) return c.pending ? Promise.race([c.pending, sleep(waitMs, c.value)]) : c.value;
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,weather_code,is_day`
      + `&hourly=precipitation,precipitation_probability&daily=weather_code,temperature_2m_max,temperature_2m_min&forecast_days=6&timezone=${encodeURIComponent(timezone)}`;
    const entry = { at: Date.now(), value: c?.value ?? null, pending: undefined as Promise<WeatherNow | null> | undefined };
    entry.pending = fetch(url, { signal: AbortSignal.timeout(10000) })
      .then(async r => (r.ok ? readWeather(await r.json() as Answer, nowLocal.replace(' ', 'T')) : null))
      .catch((e: unknown) => { console.error(`weather: ${(e as Error).message}`); return null; })
      .then(v => { entry.value = v ?? entry.value; entry.at = Date.now(); entry.pending = undefined; return entry.value; });
    this.cache.set(key, entry);
    return Promise.race([entry.pending, sleep(waitMs, entry.value)]);
  }
}

const sleep = <T>(ms: number, v: T): Promise<T> => new Promise(r => setTimeout(() => r(v), ms).unref());
