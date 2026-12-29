// Pure helpers for stepping through the files of one folder (← / →).
// No DOM and no I/O — app.js lists the folder; this decides what comes next.
import { detectKind } from './format.js';

// Same order as Explorer: case-insensitive, "page2" before "page10".
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const compare = (a, b) => byName.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);

// The files localViewer can show, in browsing order.
export function viewableNames(names) {
  return names.filter(n => !n.startsWith('.') && detectKind(n)).sort(compare);
}

// The file `delta` (+1 / -1) steps from `current` in the sorted `names`,
// wrapping at both ends: { name, index, total }, or null when there is no other
// file. A `current` that is gone (renamed, deleted) counts from where it was.
export function neighbour(names, current, delta) {
  const total = names.length;
  let at = names.indexOf(current);
  if (at < 0) at = names.findIndex(n => n.toLowerCase() === current.toLowerCase());
  if (!total || (at >= 0 && total === 1)) return null;
  if (at < 0) {
    const after = names.filter(n => compare(n, current) < 0).length;
    at = delta > 0 ? after - 1 : after;
  }
  const index = (at + delta + total) % total;
  return { name: names[index], index, total };
}

// Which way a key press steps: -1, +1, or 0 when the key belongs to something
// else — a shortcut, a form field, or a focused area that scrolls sideways.
export function arrowStep(e) {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return 0;
  const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  const el = e.target;
  if (!delta || !el?.closest) return delta;
  if (el.closest('textarea, select, input:not([type=checkbox]), [contenteditable], dialog')) return 0;
  const page = el === el.ownerDocument.body || el === el.ownerDocument.documentElement;
  return !page && el.scrollWidth > el.clientWidth + 1 && el.matches('[tabindex], pre, table') ? 0 : delta;
}
