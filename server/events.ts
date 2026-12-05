// Things that happen in one part of the server and that another part may act on, without either
// importing the other: the part where it happens emits, listeners act. A listener's error is logged
// and stays with it; the emitter never sees it.

export interface EventMap {
  /** someone touched a wall board (server/http/board.ts); the frontlight listens (server/light.ts) */
  boardTouch: { board: string };
}
type Listener<K extends keyof EventMap> = (e: EventMap[K]) => void;

export class Events {
  private listeners: { [K in keyof EventMap]: Listener<K>[] } = { boardTouch: [] };

  on<K extends keyof EventMap>(name: K, fn: Listener<K>): void {
    this.listeners[name].push(fn);
  }

  emit<K extends keyof EventMap>(name: K, e: EventMap[K]): void {
    for (const fn of this.listeners[name]) {
      try {
        fn(e);
      } catch (err) {
        console.error(`${name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}
