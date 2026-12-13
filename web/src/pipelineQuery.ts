/**
 * The next pipeline query string after one control changes.
 *
 * PURE and its own file so the rule can be tested without a browser. A
 * filter change goes back to the first page; the pager's own change must not,
 * or Next and Previous do nothing -- which is what happened until 2026-12,
 * leaving every application after the fiftieth unreachable.
 */
export function nextPipelineQuery(current: string, key: string, value: string): string {
  const next = new URLSearchParams(current);
  if (value === '') next.delete(key);
  else next.set(key, value);
  if (key !== 'offset') next.delete('offset');
  return next.toString();
}
