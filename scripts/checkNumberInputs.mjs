/**
 * Every number input lets the mouse wheel scroll the page, not the value.
 * See web/src/numberInput.ts for the score that changed under a reviewer.
 */
import { readFileSync, readdirSync } from 'node:fs';

const bad = [];
let seen = 0;
for (const f of readdirSync('web/src').filter((n) => n.endsWith('.tsx'))) {
  const text = readFileSync(`web/src/${f}`, 'utf8');
  const re = /<input\b[^>]*?type="number"[^>]*?\/?>/gs;
  for (const m of text.matchAll(re)) {
    seen += 1;
    if (!m[0].includes('onWheel=')) {
      bad.push(`web/src/${f}:${text.slice(0, m.index).split('\n').length}`);
    }
  }
}
if (bad.length) {
  console.error('A number input without onWheel={blurOnWheel}: scrolling over it changes the value.');
  for (const b of bad) console.error('  ' + b);
  process.exit(1);
}
if (seen === 0) {
  console.error('check:number-inputs found no number inputs at all; the pattern is probably wrong.');
  process.exit(1);
}
console.log(`check:number-inputs OK -- ${seen} number inputs, all blur on wheel`);
