/*
 * WHERE THE BROWSER IS. Every e2e harness used to name
 * /opt/pw-browsers/chromium-1194 directly. The container image moved to a
 * newer Chromium, the directory number changed, and all 24 harnesses failed
 * before running a single step -- 0 of 25 as shipped, on 2026-12-13.
 *
 * Order: PLAYWRIGHT_CHROMIUM if set, then whichever chromium-* build the
 * image actually holds (newest first), then undefined, which lets Playwright
 * use its own bundled browser on a developer's machine.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export function findChromium(root = '/opt/pw-browsers') {
  if (process.env.PLAYWRIGHT_CHROMIUM) return process.env.PLAYWRIGHT_CHROMIUM;
  let builds = [];
  try {
    builds = readdirSync(root)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  } catch {
    return undefined;
  }
  for (const b of builds) {
    for (const sub of ['chrome-linux64', 'chrome-linux']) {
      const p = join(root, b, sub, 'chrome');
      if (existsSync(p)) return p;
    }
  }
  return undefined;
}
