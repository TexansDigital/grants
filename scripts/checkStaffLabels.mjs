/**
 * Every on-screen label the staff job list quotes must exist on a screen.
 *
 * WHAT HAPPENED (2026-12). The 2025 reporting runbook told the team to press
 * "Preview the letters", "Accept" and "Send it back with notes". None of the
 * three existed any more; the buttons had been renamed weeks earlier and the
 * document was never told. A reader following it step by step stops at the
 * first label that is not there and concludes the app is broken -- the exact
 * "I don't know where to go" this project keeps producing.
 *
 * WHAT IT CHECKS. docs/STAFF-JOBS.md is written so that EVERY **bold** phrase
 * and every cell of its "Button" column is a label on screen. Each one must
 * appear verbatim somewhere under web/src. A path written "A → B" is checked
 * part by part. A capital N stands for a number the screen fills in, so
 * "Send N now" matches `Send ${count} now`.
 *
 * WHY ONLY THAT FILE. The older runbooks bold whole sentences for emphasis,
 * and a check that flags emphasis gets switched off. The job list is the
 * front door; it is kept to this rule so it can be held to it.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : /\.(tsx?|ts)$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}

/*
 * Source as a reader would see it: entities and escapes decoded, and JSX text
 * split over lines joined back up, so a label wrapped by the formatter still
 * matches.
 */
const source = walk(join(root, 'web/src'))
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n')
  .replace(/&rarr;/g, '→')
  .replace(/&mdash;/g, '—')
  .replace(/\\u2019|&rsquo;/g, '’')
  .replace(/\\u2026|&hellip;/g, '…')
  .replace(/\{' '\}/g, ' ')
  .replace(/\s*\n\s*/g, ' ');

const doc = readFileSync(join(root, 'docs/STAFF-JOBS.md'), 'utf8');

const phrases = new Set();
for (const m of doc.matchAll(/\*\*([^*]+)\*\*/g)) phrases.add(m[1].replace(/\s+/g, ' ').trim());

// The "Button" column of every table that has one.
const lines = doc.split('\n');
for (let i = 0; i < lines.length; i++) {
  const head = lines[i].split('|').map((c) => c.trim());
  const col = head.indexOf('Button');
  if (col < 0) continue;
  for (let j = i + 2; j < lines.length && lines[j].startsWith('|'); j++) {
    const cell = lines[j].split('|').map((c) => c.trim())[col];
    if (cell) phrases.add(cell);
  }
}

/* Sentences in bold that are not labels. Explicit, and short on purpose. */
const NOT_LABELS = new Set([
  'The rule this file enforces:',
  'Nothing on To do',
  'Trigger:',
  'Start:',
  'Before it:',
  'Steps:',
  'Done when:',
  'Whether an email was delivered',
  'Paying a grant.',
  'Board and league reporting.',
]);

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function found(label) {
  const normal = label.replace(/'/g, '’');
  for (const candidate of new Set([label, normal])) {
    /*
     * N is a number the screen fills in: `${...}` or `{...}` in the source.
     * A plural "s" may likewise be computed (`organization{n === 1 ? '' : 's'}`).
     * The caret on the More button is decoration in its own span.
     */
    const pattern = escape(candidate.replace(/\s*▾$/, ''))
      .split(/\bN\b/)
      .join('\\$?\\{[^}]+\\}')
      .replace(/s\b/g, "(?:s|\\$?\\{[^}]*\\})");
    if (new RegExp(pattern).test(source)) return true;
  }
  return false;
}

const missing = [];
let checked = 0;
for (const phrase of phrases) {
  if (NOT_LABELS.has(phrase)) continue;
  for (const part of phrase.split(/\s*→\s*/)) {
    checked++;
    if (!found(part)) missing.push(part);
  }
}

if (missing.length) {
  console.error('docs/STAFF-JOBS.md quotes labels that are on no screen:');
  for (const m of missing) console.error(`  "${m}"`);
  console.error('Fix the document to say what the screen says, or fix the screen.');
  process.exit(1);
}
console.log(`Staff labels OK: ${checked} labels in docs/STAFF-JOBS.md found on screen`);
