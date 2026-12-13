import type { WheelEvent } from 'react';

/**
 * A focused number box changes its value when the mouse wheel scrolls over
 * it. A reviewer scrolling down the scoring sheet turned a 6 into a 5, which
 * then autosaved on blur (2026-12 review). Dropping focus lets the wheel
 * scroll the page instead, which is what the person meant.
 *
 * Every type="number" input in web/src carries this; scripts/checkNumberInputs.mjs
 * fails the build on one that does not.
 */
export function blurOnWheel(e: WheelEvent<HTMLInputElement>): void {
  e.currentTarget.blur();
}
