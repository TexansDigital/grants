/**
 * Scroll to the section a link named, once that section exists AND has
 * stopped moving.
 *
 * WHY THIS EXISTS. Links like "/reporting#email-grantees" (To do's "Preview
 * the emails", the Programs checklist) landed at the TOP of Reports. The
 * browser only jumps to a fragment that is in the page when the address
 * changes; in this app the section is rendered after its data loads, and
 * client-side navigation never asks the browser to jump at all. So a link
 * that named a section was, in practice, a link to the page -- and the
 * person had to find the section themselves, which is the whole problem the
 * link existed to solve (2026-12 review).
 *
 * WHY IT KEEPS WATCHING. The first version scrolled the moment the element
 * existed. On Reports the email panel exists before the report list has
 * loaded, so it scrolled to a panel near the top -- and then thirteen rows
 * arrived above it and pushed it off the screen, and the reload took keyboard
 * focus with it. scripts/e2e-journeys.mjs caught it with thirteen rows; with
 * one fixture row, every earlier check passed. So: follow the element until
 * its place in the DOCUMENT has held still for a moment, re-finding it if it
 * was replaced, and give up at once if the person scrolls, clicks or types --
 * their hand on the page outranks the link's.
 *
 * Gives up quietly after `timeoutMs`: a fragment that never appears is a page
 * that changed, not a reason to throw.
 */
export function scrollToFragment(hash: string, timeoutMs = 4000): () => void {
  const id = decodeURIComponent(hash.replace(/^#/, ''));
  if (!id) return () => {};
  const started = Date.now();
  const SETTLED_MS = 400;
  let frame = 0;
  let cancelled = false;
  let placed: HTMLElement | null = null;
  let placedAt = 0;
  let stableSince = 0;

  const stop = () => {
    cancelled = true;
    cancelAnimationFrame(frame);
    for (const type of INTERRUPTS) window.removeEventListener(type, onInput, true);
  };
  /*
   * Only input the person made. Programmatic scrolling fires `scroll`, which
   * is why `scroll` is not in this list and `wheel`/`touchmove` are.
   */
  const onInput = () => stop();
  const INTERRUPTS = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;
  for (const type of INTERRUPTS) window.addEventListener(type, onInput, true);

  /** The element's position in the document, which scrolling does not change. */
  const docTop = (el: HTMLElement) => el.getBoundingClientRect().top + window.scrollY;

  const place = (el: HTMLElement) => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    /*
     * The first jump may be smooth; a correction after the page shifted is
     * instant, because a second glide reads as the page fighting the reader.
     */
    el.scrollIntoView({ block: 'start', behavior: placed || reduce ? 'auto' : 'smooth' });
    /*
     * Focus follows, so a keyboard or screen-reader user starts reading at
     * the section rather than at the top of a page they were moved down.
     * A heading inside it if there is one; the section itself otherwise.
     */
    const target = (el.querySelector('h2, h3, h4') as HTMLElement | null) ?? el;
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
    placed = el;
    placedAt = docTop(el);
    stableSince = Date.now();
  };

  const tick = () => {
    if (cancelled) return;
    const el = document.getElementById(id);
    const now = Date.now();
    if (el) {
      const moved = el !== placed || Math.abs(docTop(el) - placedAt) > 4;
      const focusLost = placed !== null && !el.contains(document.activeElement);
      if (moved || focusLost) place(el);
      else if (now - stableSince >= SETTLED_MS) return stop();
    }
    if (now - started < timeoutMs) frame = requestAnimationFrame(tick);
    else stop();
  };
  frame = requestAnimationFrame(tick);
  return stop;
}
