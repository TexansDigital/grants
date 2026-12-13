/**
 * No program's name is written into the code.
 *
 * CLAUDE.md: "Nothing about Inspire Change is hard-coded." Two sign-in emails
 * said "Inspire Change application" for every program until 2026-12, so a
 * second program's applicants would have been told they were applying to the
 * first. Comments may name it (they explain history); code may not.
 *
 * Scans src/ (except the seed, which IS the program's data) and web/src/.
 * Exits 1 naming each line.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const NAMES = ['Inspire Change'];
const ROOTS = ['src', 'web/src'];
const SKIP = [/^src\/seed\//, /^src\/import\//];

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (/\.(ts|tsx)$/.test(p)) yield p;
  }
}

/* Blank out comments, keeping line numbers. Strings are left alone. */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`])\/\/[^\n]*/g, (m, pre) => pre + ' '.repeat(m.length - pre.length))
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, (m) => m.replace(/[^\n]/g, ' '));
}

const problems = [];
let scanned = 0;
for (const root of ROOTS) {
  for (const file of files(root)) {
    if (SKIP.some((re) => re.test(file))) continue;
    scanned += 1;
    const lines = stripComments(readFileSync(file, 'utf8')).split('\n');
    lines.forEach((line, i) => {
      for (const n of NAMES) if (line.includes(n)) problems.push(`${file}:${i + 1}: "${n}" in code`);
    });
  }
}

if (problems.length) {
  console.error('A program name is written into the code. Read it from the program instead:');
  for (const p of problems) console.error('  ' + p);
  process.exit(1);
}
console.log(`check:programs OK -- ${scanned} files, no program name outside comments and the seed`);
