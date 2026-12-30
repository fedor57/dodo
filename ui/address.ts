// Dialogs that show one item (a task, a goal, an event, a message) have an address of their own:
// opening one adds a history entry, so Back closes it, Forward opens it again and the link leads to it.
// The page under the dialogs is S.returnHash; ui/app.ts route() opens what an address names.
import { S, enc } from './core.ts';
import { closeAbove, type Layer } from './pickers.ts';

type ItemKind = 'task' | 'goal' | 'event' | 'message';
/** Kept with a dialog's history entry. n: its place among the dialog entries since the page (from 1);
 * inApp: that page is in the history before them (not so when dodo was opened by the item's link). */
interface Entry { over: string; n: number; inApp: boolean }
interface OpenItem { layer: Layer; href: string; n: number; inApp: boolean }

const items: OpenItem[] = []; // bottom to top
let routing = false; // closing because the address changed, so the address stays as it is

export const itemHref = (kind: ItemKind, space: string, path: string, query = ''): string =>
  `#/${kind}/${enc(space)}/${path.split('/').map(enc).join('/')}${query && '?' + query}`;

function entry(): Entry | null {
  const s: unknown = history.state;
  return s && typeof s === 'object' && 'over' in s && 'n' in s && 'inApp' in s
    && typeof s.over === 'string' && typeof s.n === 'number' && typeof s.inApp === 'boolean' ? { over: s.over, n: s.n, inApp: s.inApp } : null;
}
const plain = (href: string): string => { try { return decodeURIComponent(href); } catch { return href; } };
const isAt = (href: string): boolean => plain(location.hash) === plain(href);
const place = (i: OpenItem): void => { const e = entry(); if (e) Object.assign(i, { n: e.n, inApp: e.inApp }); };
const page = (): string => S.returnHash || '#/today';
const next = (): Entry => { const e = entry(); return e ? { ...e, n: e.n + 1 } : { over: page(), n: 1, inApp: true }; };

/** The dialog shows the item at `href`: a new history entry, or with `replace` the same one (the
 * item was renamed, or the dialog moved on to the next). Closing the dialog goes back to what is under it. */
export function setAddress(layer: Layer, href: string, replace = false): void {
  let item = items.find(i => i.layer === layer);
  const was = item?.href;
  if (!item) {
    const it = item = { layer, href, n: 1, inApp: true };
    items.push(it);
    const before = layer.onClose;
    layer.onClose = reason => {
      if (before?.(reason) === false) return false;
      items.splice(items.indexOf(it), 1);
      if (!routing && isAt(it.href)) leave();
      return true;
    };
  }
  item.href = href;
  if (!isAt(href)) {
    if (!replace) history.pushState(next(), '', href);
    else if (was && isAt(was)) history.replaceState(history.state, '', href);
    else return; // another dialog is over it: the address is that one's
  }
  place(item);
}

/** From a closed dialog's entry to the one of the dialog under it, or of the page. */
function leave(): void {
  const e = entry(), under = items.at(-1);
  if (e && under && under.n < e.n) history.go(under.n - e.n);
  else if (e?.inApp && !under) history.go(-e.n);
  else history.replaceState(null, '', under?.href ?? e?.over ?? page());
}

/** Nothing could be opened at this address: back to the page's own. */
export function dropAddress(href: string): void { if (isAt(href)) history.replaceState(null, '', page()); }

/** Is this dialog the topmost one with an address? One under another is not reused but opened anew. */
export const isTopItem = (layer: Layer): boolean => items.at(-1)?.layer === layer;

/** Close one dialog, also one under others, without moving in the history. */
export function closeQuietly(layer: Layer): void {
  routing = true;
  try { layer.close('route'); } finally { routing = false; }
}

/** The address is a page's: no dialogs. */
export function closeItems(from = 0): void { while (items.length > from) { const { layer } = items.at(-1)!; closeAbove(layer); closeQuietly(layer); } }

/** The address is an item's. True: it is open already (what was over it is closed). Otherwise the
 * dialogs that do not belong under it are closed; one of the same kind stays if `reuse`, to show it. */
export function arriveAt(reuse: boolean): boolean {
  const at = items.findIndex(i => isAt(i.href)), n = entry()!.n;
  if (at >= 0) { closeItems(at + 1); place(items[at]!); return true; }
  const first = items.findIndex(i => i.n >= n);
  if (first >= 0) {
    const kind = (href: string) => href.split('/')[1];
    closeItems(reuse && kind(items[first]!.href) === kind(location.hash) ? first + 1 : first);
  }
  return false;
}

/** The page under the item at this address. An entry made by a link gets its place in the history here;
 * `fallback`: the page when dodo was opened by the link. */
export function pageUnder(fallback: string): string {
  if (!entry()) {
    // a link in a dialog leads on from that dialog, one in a page from the page
    const top = items.at(-1);
    history.replaceState({ over: S.returnHash === undefined ? fallback : page(), n: (top?.n ?? 0) + 1, inApp: top ? top.inApp : S.returnHash !== undefined } satisfies Entry, '');
  }
  return entry()!.over;
}
