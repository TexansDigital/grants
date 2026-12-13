/**
 * Guard the stylesheets against reading custom properties nothing defines.
 *
 *   npm run check:css
 *
 * The checks live in src/lib/cssCheck.ts so the test suite can exercise them;
 * this file is only the CLI around them.
 *
 * NOT A VITEST TEST, and that is the second bug this file records. The first
 * attempt imported the stylesheets with `?raw` from inside the suite, which
 * runs under vitest-pool-workers: CSS imports resolve to an EMPTY STRING
 * there, so every assertion passed against nothing at all. A green test that
 * checks a zero-length string is worse than no test. Node reads files; this
 * runs in Node.
 */
import { readFileSync } from 'node:fs';
import { cssTokenProblems } from '../src/lib/cssCheck';

const FILES = ['web/src/theme.css', 'web/src/form.css', 'web/src/internal.css'];

const sheets = FILES.map((name) => ({ name, body: readFileSync(name, 'utf8') }));

// If a stylesheet ever reads as empty, say so rather than reporting "no
// problems found" -- which is exactly how the vitest version lied.
const empty = sheets.filter((s) => s.body.trim().length === 0);
if (empty.length > 0) {
  console.error(`stylesheets read as empty: ${empty.map((s) => s.name).join(', ')}`);
  process.exit(1);
}

const problems = cssTokenProblems(sheets);
if (problems.length > 0) {
  console.error(
    'CSS custom properties read but never defined ' +
      '(the whole declaration is dropped, silently):\n' +
      problems
        .map((p) => `  - ${p.sheet}:${p.line}  ${p.token}\n      ${p.context}`)
        .join('\n'),
  );
  process.exit(1);
}

/*
 * EVERY TINTED GROUND HAS A DARK VALUE. The -bg and -line tokens are pale
 * fills made for a white page; none was redefined for the dark staff theme,
 * so every error banner there was a pastel card with 2.4:1 text (2026-12).
 */
const theme = sheets.find((s) => s.name.endsWith('theme.css'))!.body;
const block = (selector: string): Set<string> => {
  const start = theme.indexOf(`${selector} {`);
  if (start < 0) return new Set();
  const body = theme.slice(start, theme.indexOf('\n}', start));
  return new Set([...body.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)].map((m) => m[1]!));
};
const light = block(':root');
const dark = block("[data-surface='internal'][data-theme='dark']");
const tinted = [...light].filter((t) => /-(bg|line)$/.test(t));
if (tinted.length === 0 || dark.size === 0) {
  console.error('check:css could not read the theme blocks; the selectors have moved.');
  process.exit(1);
}
const missing = tinted.filter((t) => !dark.has(t));
if (missing.length > 0) {
  console.error(
    'Tinted tokens with no dark value (a pastel card on the dark staff theme):\n' +
      missing.map((t) => `  - ${t}`).join('\n'),
  );
  process.exit(1);
}

const bytes = sheets.reduce((n, s) => n + s.body.length, 0);
console.log(
  `CSS OK: ${sheets.length} stylesheets, ${bytes.toLocaleString()} bytes, ` +
    'every var() without a fallback resolves',
);
