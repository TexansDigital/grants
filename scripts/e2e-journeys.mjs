/**
 * Staff jobs, walked from To do with clicks only.
 *
 *   npm run e2e:journeys
 *
 * WHY THIS EXISTS (2026-12). Three times in a month somebody on the
 * Foundation team could not find where to do a job, and every browser test
 * here had passed. They passed because they never walked anywhere: across the
 * harnesses there were 93 `page.goto` calls and not one click on a navigation
 * link. Each screen was tested by teleporting onto it, so a screen nobody
 * could REACH looked as healthy as one everybody could.
 *
 * So each journey here starts where a person starts -- To do, or the top
 * navigation -- and may only click. `page.goto` is allowed once, for the
 * start; a second call throws. A journey ends on the control that does the
 * job, visible, in the viewport, without scrolling to find it.
 *
 * The jobs are the reporting ones from docs/STAFF-JOBS.md.
 *
 * THE LINKS ARE THE REAL ONES. Staff screens sit behind Cloudflare Access, so
 * like every staff harness this runs on a fixture API. The To do rows'
 * destinations, though, are imported from src/lib/todoLinks.ts -- the module
 * the server builds them with -- so moving a screen or an anchor fails here.
 *
 * WHAT IT DOES NOT PROVE: anything about the server's SQL or its access
 * rules (test/todo.test.ts and test/signInEmail.test.ts), or that a person
 * understands the screen once they arrive. That last one needs a person.
 */

import { chromium } from 'playwright';
import { findChromium } from './lib/browser.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { watchRenderErrors } from './lib/renderErrors.mjs';
import { TODO_LINKS } from '../src/lib/todoLinks.ts';

/*
 * Every menu label by path: the main menu (Shell.tsx NAV_ITEMS) and the second
 * row under Grants and Organizations (App.tsx). Same reading as
 * scripts/checkNavLabels.mjs.
 */
const MENU_LABELS = new Map();
{
  const read = (f) => readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');
  for (const src of [read('Shell.tsx'), read('App.tsx')]) {
    for (const m of src.matchAll(/path:\s*'(\/[^']*)',\s*label:\s*'([^']+)'/g)) {
      // The section's own entry is the wider one; the sub-view names the page.
      MENU_LABELS.set(m[1], m[2]);
    }
  }
  if (MENU_LABELS.size < 10) throw new Error(`read only ${MENU_LABELS.size} menu labels`);
}

const BROWSER = findChromium();

let failures = 0;
const check = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(
    `${ok ? 'PASS' : 'FAIL'}  ${label}` +
      (ok ? '' : `\n        expected ${JSON.stringify(expected)}\n        actual   ${JSON.stringify(actual)}`),
  );
};
const truthy = (label, value) => {
  const ok = Boolean(value);
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `\n        got ${JSON.stringify(value)}`}`);
};

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.map': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function serveAssets(root) {
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    const candidate = join(root, normalize(path));
    const wanted = candidate.startsWith(root) && path !== '/' ? candidate : join(root, 'index.html');
    readFile(wanted)
      .then((body) => {
        res.writeHead(200, { 'content-type': TYPES[extname(wanted)] ?? 'application/octet-stream' });
        res.end(body);
      })
      .catch(() =>
        readFile(join(root, 'index.html')).then(
          (body) => {
            res.writeHead(200, { 'content-type': 'text/html' });
            res.end(body);
          },
          () => {
            res.writeHead(404, { 'content-type': 'text/plain' });
            res.end('not found');
          },
        ),
      );
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

const json = (route, body) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

// ---- fixtures: invented organizations, per CLAUDE.md ------------------------

const PROGRAM = {
  id: 'p1', name: 'Inspire Change', slug: 'inspire-change', status: 'active',
  fiscal_year: 2025, compliance_policy: 'warn',
};
const ORG_ID = 'b1111111-1111-4111-8111-111111111111';
const OLD_ADDRESS = 'director@bayouharbor.example.org';
const NEW_ADDRESS = 'programs@bayouharbor.example.org';

/* Built with the server's own link builders; see the header. */
const TODO = [
  {
    id: 'emails:today', kind: 'emails_due', title: 'Grant report emails',
    detail: '13 grantees are due an email about their report today (13 first emails). ' +
      'Nothing goes until you read the list and press Send.',
    href: TODO_LINKS.emailGrantees, dueAt: null, urgency: 'now',
  },
  {
    id: `refused:${ORG_ID}`, kind: 'email_refused', title: 'Bayou Harbor Trust',
    detail: `Our email did not reach them: ${OLD_ADDRESS} — bounced. Check the address, and change it if it is wrong.`,
    href: TODO_LINKS.signIns(ORG_ID), dueAt: null, urgency: 'now',
  },
  {
    id: 'form-draft:f2', kind: 'report_form', title: 'Inspire Change',
    detail: 'Report form version 2 is built and not yet published. Read it, then publish it.',
    href: TODO_LINKS.reportForm(PROGRAM.id), dueAt: null, urgency: 'soon',
  },
];

const FORMS = [
  {
    id: 'f1', program_id: 'p1', form_key: 'report', stage_id: null, kind: 'report',
    name: 'Inspire Change report', version: 1, status: 'published',
    published_at: '2026-11-01T00:00:00.000Z', program_name: 'Inspire Change', stage_name: null,
  },
  {
    id: 'f2', program_id: 'p1', form_key: 'report', stage_id: null, kind: 'report',
    name: 'Inspire Change report', version: 2, status: 'draft',
    published_at: null, program_name: 'Inspire Change', stage_name: null,
  },
];

const ROUND = {
  grants: 13, metrics: 9, metricsChangedSinceForm: false,
  draftReportForm: { id: 'f2', version: 2 },
  reports: {
    total: 0, owed: 0, neverEmailed: 0, waitingForForm: 0, filed: 0,
    accepted: 0, waived: 0, organizationsWithNoContact: 0, nextDue: null,
  },
};

/*
 * Enough rows that the panels at the foot of Reports sit well below the first
 * screen. With one row a "did it scroll there" check passes whether or not
 * anything scrolled.
 */
const PORTFOLIO = {
  total: 13,
  rows: Array.from({ length: 13 }, (_, i) => ({
    reportPeriodId: `rp-${i}`, awardId: `aw-${i}`, organizationId: `org-${i}`,
    organizationName: `Invented Grantee ${i + 1}`, programName: 'Inspire Change',
    label: '2025 grant update', periodType: 'interim', dueDate: '2027-01-29',
    status: 'open', awardedAmountCents: 2_500_000, submittedAt: null,
    fundsSpentCents: null, daysUntilDue: 47, overdue: false,
  })),
};

function overview(email) {
  return {
    id: ORG_ID, legalName: 'Bayou Harbor Trust', ein: '871234567', einVerifiedAt: null,
    website: null, mission: null, annualOperatingBudgetCents: null, status: 'active',
    mergedIntoId: null, mergedIntoName: null,
    awards: [{
      id: 'a2222222-2222-4222-8222-222222222222', programName: 'Inspire Change',
      awardedAmountCents: 3_500_000, awardedAt: '2025-10-01T00:00:00.000Z', status: 'active',
      termStart: null, termEnd: null, reportsTotal: 1, reportsAccepted: 0,
      reportsOverdue: 0, reportsOutstanding: 1,
    }],
    applications: [],
    /*
     * One contact who is also the sign-in, and one on file who cannot sign
     * in and has no name -- the server sends the address as the name then,
     * which is the case that printed an email under "Name".
     */
    contacts: [
      { name: 'Rosa Delgado', email, jobTitle: 'Executive Director', isPrimary: true,
        hasAccount: true, lastLoginAt: null },
      { name: 'grants@bayouharbor.example.org', email: 'grants@bayouharbor.example.org',
        jobTitle: null, isPrimary: false, hasAccount: false, lastLoginAt: null },
    ],
    totalAwardedCents: 3_500_000,
    hasAccount: true, lastSignInAt: null,
    signIns: [{ userId: 'u-g1', email, role: 'grantee', lastLoginAt: null }],
  };
}

const calls = { emailChange: [] };
/* Set by the shape check for Reports on the day nothing has been asked. */
let noReportsYet = false;

async function stubApi(page) {
  let address = OLD_ADDRESS;
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    if (p === '/api/session') {
      return json(route, { user: { id: 'u1', email: 'staff@example.org', role: 'admin' } });
    }
    if (p === '/api/todo') {
      return json(route, { items: TODO, generatedAt: '2026-12-13T12:00:00.000Z', complete: true });
    }
    if (p === '/api/programs') return json(route, { programs: [PROGRAM] });
    if (p === '/api/cycles') return json(route, { cycles: [] });
    if (p === '/api/forms') return json(route, { forms: FORMS });
    if (p === '/api/programs/p1/report-round') return json(route, ROUND);
    if (p === '/api/reports') return json(route, noReportsYet ? { total: 0, rows: [] } : PORTFOLIO);
    if (p === '/api/awards') return json(route, { rows: [], total: 0 });
    if (p === '/api/organizations') return json(route, { rows: [], total: 0 });
    if (p === '/api/applications') return json(route, { applications: [], total: 0 });
    // The rest of the staff pages, for the shape check. Empty, the state a
    // new program is in; the shape must hold before there is any data.
    if (p === '/api/grantee-claims') return json(route, { claims: [] });
    if (p === '/api/impact') return json(route, { generatedAt: 'x', year: null, years: [], programs: [] });
    if (p === '/api/retention') return json(route, { upcoming: [], purged: [] });
    if (p === '/api/data-health') {
      return json(route, { generatedAt: '2026-12-13T12:00:00.000Z', checks: [], blocking: 0, attention: 0 });
    }
    if (p === '/api/storage') {
      return json(route, { totalBytes: 0, byParent: [], unretainedBytes: 0, mediaBytes: 0,
        mediaFiles: 0, estimatedMonthlyUsd: 0, overWatchThreshold: false });
    }
    if (p === '/api/dashboard') {
      return json(route, { generatedAt: '2026-12-13T12:00:00.000Z', awardTotals: [], funnel: [],
        compliance: [], metrics: [], disbursement: [], budget: [], notAvailable: [] });
    }

    const change = p.match(/^\/api\/organizations\/([^/]+)\/sign-ins\/([^/]+)\/email$/);
    if (change && req.method() === 'POST') {
      const body = JSON.parse(req.postData() ?? '{}');
      calls.emailChange.push({ org: change[1], user: change[2], ...body });
      address = body.email;
      return json(route, {
        account: { userId: change[2], email: body.email, role: 'grantee', lastLoginAt: null },
      });
    }
    if (p === `/api/organizations/${ORG_ID}`) return json(route, overview(address));
    if (p.startsWith(`/api/organizations/${ORG_ID}/`)) return json(route, { events: [], rows: [] });
    return json(route, {});
  });
}

/**
 * A page that may be opened at its start and then only clicked through. A
 * second goto is a journey that teleported, which is the bug this file exists
 * to catch, so it throws rather than quietly working.
 */
async function startAt(browser, base, path) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await stubApi(page);
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto(`${base}${path}`);
  page.goto = async () => {
    throw new Error('A journey may not type a URL after its start. Click instead.');
  };
  return { page, errors };
}

/** True when the element's top edge is on screen: arrived, not "somewhere below". */
async function inView(locator) {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.top < window.innerHeight;
  });
}

async function main() {
  const root = normalize(join(process.cwd(), 'public'));
  const { server, port } = await serveAssets(root);
  const base = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ executablePath: BROWSER });
  watchRenderErrors(browser, (m) => check(m, false, true));

  try {
    // ---- Email grantees about their report --------------------------------
    {
      const { page, errors } = await startAt(browser, base, '/to-do');
      await page.getByRole('button', { name: /^Preview the emails/ }).click();
      const panel = page.locator('#email-grantees');
      await panel.waitFor({ timeout: 10_000 });
      check('Email: To do lands on Grants → Reports', new URL(page.url()).pathname, '/reporting');
      await page.waitForFunction(() => {
        const el = document.getElementById('email-grantees');
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.top < window.innerHeight;
      }, null, { timeout: 6_000 }).catch(() => {});
      truthy('Email: the Email grantees panel is on screen, not below the list', await inView(panel));
      check('Email: and keyboard focus is on its heading',
        await page.evaluate(() => document.activeElement?.textContent?.trim()), 'Email grantees');
      truthy('Email: the preview button is right there',
        await panel.getByRole('button', { name: /Preview today’s emails/ }).isVisible());
      check('Email: no console errors', errors, []);
      await page.close();
    }

    // ---- Fix an address our email could not reach -------------------------
    {
      const { page, errors } = await startAt(browser, base, '/to-do');
      await page.getByRole('button', { name: /^Check the address/ }).click();
      const panel = page.locator('#sign-ins');
      await panel.waitFor({ timeout: 10_000 });
      check('Address: To do lands on the organization',
        new URL(page.url()).pathname, `/organizations/${ORG_ID}`);
      await page.waitForTimeout(600);
      truthy('Address: on its Who can sign in panel', await inView(panel));
      truthy('Address: which shows the address that bounced', (await panel.innerText()).includes(OLD_ADDRESS));

      await panel.getByRole('button', { name: /Change sign-in email/ }).click();
      await panel.getByLabel('New sign-in email').fill(NEW_ADDRESS);
      let confirmText = '';
      page.once('dialog', (d) => {
        confirmText = d.message();
        void d.accept();
      });
      await panel.getByRole('button', { name: 'Save new address' }).click();
      await panel.locator('[role="status"]').waitFor({ timeout: 10_000 });
      truthy('Address: the confirm names both addresses',
        confirmText.includes(OLD_ADDRESS) && confirmText.includes(NEW_ADDRESS));
      check('Address: one change was sent, for that account',
        calls.emailChange.map((c) => [c.org, c.user, c.email]), [[ORG_ID, 'u-g1', NEW_ADDRESS]]);
      truthy('Address: and the panel now shows the new address',
        (await panel.innerText()).includes(NEW_ADDRESS));
      check('Address: no console errors', errors, []);
      await page.close();
    }

    // ---- Publish the report form ------------------------------------------
    {
      const { page, errors } = await startAt(browser, base, '/to-do');
      await page.getByRole('button', { name: /^Open the form/ }).click();
      const checklist = page.locator(`#collect-reports-${PROGRAM.id}`);
      await checklist.waitFor({ timeout: 10_000 });
      check('Form: To do lands on Programs', new URL(page.url()).pathname, '/configuration');
      await page.waitForTimeout(600);
      truthy('Form: on that program’s report checklist', await inView(checklist));
      truthy('Form: with Publish beside the step',
        await checklist.getByRole('button', { name: /^Publish/ }).first().isVisible());
      check('Form: no console errors', errors, []);
      await page.close();
    }

    // ---- Start a report round (a calendar job: from the navigation) --------
    {
      const { page, errors } = await startAt(browser, base, '/to-do');
      await page.getByRole('navigation').getByRole('link', { name: 'Grants', exact: true })
        .or(page.getByRole('navigation').getByRole('button', { name: 'Grants', exact: true }))
        .first().click();
      await page.getByRole('link', { name: 'Reports', exact: true })
        .or(page.getByRole('button', { name: 'Reports', exact: true }))
        .first().click();
      const start = page.locator('#ask-grantees');
      await start.waitFor({ timeout: 10_000 });
      check('Round: Grants → Reports is two clicks from To do', new URL(page.url()).pathname, '/reporting');
      check('Round: the panel says what it is for',
        await page.locator('#ask-grantees-heading').innerText(), 'Start a report round');
      truthy('Round: and it comes before the email step, as the job does',
        await page.evaluate(() => {
          const a = document.getElementById('ask-grantees');
          const b = document.getElementById('email-grantees');
          return Boolean(a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        }));
      truthy('Round: the dry-run button is there',
        await start.getByRole('button', { name: 'Show me who would be asked' }).isVisible());
      check('Round: no console errors', errors, []);
      await page.close();
    }
    // ---- The shape every page shares (2026-12) ----------------------------
    /*
     * "All of these pages look exactly the same" (Adam). Each page now opens
     * with one header -- where you are, a title, what it is for, how it
     * stands -- and at most one main button. These pin that, and two bugs
     * found while building it: Programs carried a route heading per program,
     * so the router focused whichever came first, and a fixed-width badge
     * column on To do cut "NOT DELIVERED" to "NOT DELIV".
     */
    for (const [name, path] of [
      ['To do', '/to-do'],
      ['Reports', '/reporting'],
      // Where "Start a report round" appeared twice in production.
      ['Reports, nothing asked yet', '/reporting'],
      ['Programs', '/configuration'],
      ['Organization', `/organizations/${ORG_ID}`],
      // Phase 2a (2026-12): every remaining page a member of staff reaches
      // from the menu.
      ['Grants', '/awards'],
      ['Organizations', '/organizations'],
      ['Past grantee claims', '/past-grantees'],
      ['Applications', '/pipeline'],
      ['Impact', '/impact'],
      ['Results', '/dashboard'],
      ['Data health', '/data-health'],
      ['Retention', '/retention'],
    ]) {
      noReportsYet = name === 'Reports, nothing asked yet';
      const { page, errors } = await startAt(browser, base, path);
      await page.locator('.page-header').first().waitFor({ timeout: 10_000 });
      await page.waitForTimeout(400);
      const shape = await page.evaluate(() => ({
        headers: document.querySelectorAll('.page-header').length,
        routeHeadings: document.querySelectorAll('[data-route-heading]').length,
        titleIsRouteHeading: Boolean(document.querySelector('.page-header [data-route-heading]')),
        purpose: Boolean(document.querySelector('.page-header .page-purpose')?.textContent?.trim()),
        mainButtons: document.querySelectorAll('.page-header-action button, .page-header-action a').length,
        // The header's button must not be repeated elsewhere on the page.
        repeatedMain: (() => {
          const main = document.querySelector('.page-header-action button, .page-header-action a');
          if (!main) return 0;
          const label = main.textContent.trim();
          return [...document.querySelectorAll('main button, main a')]
            .filter((b) => b !== main && b.textContent.trim() === label).length;
        })(),
        headerText: document.querySelector('.page-header')?.textContent ?? '',
        clippedBadges: [...document.querySelectorAll('.badge')]
          .filter((b) => b.scrollWidth > b.clientWidth + 1)
          .map((b) => b.textContent),
      }));
      check(`Shape ${name}: one page header`, shape.headers, 1);
      check(`Shape ${name}: exactly one route heading`, shape.routeHeadings, 1);
      truthy(`Shape ${name}: and it is the header's title`, shape.titleIsRouteHeading);
      truthy(`Shape ${name}: with a sentence on what the page is for`, shape.purpose);
      truthy(`Shape ${name}: at most one main button`, shape.mainButtons <= 1);
      check(`Shape ${name}: and it is not repeated further down`, shape.repeatedMain, 0);
      /*
       * THE PAGE AGREES WITH THE MENU THAT LED HERE. Results was headed
       * "Dashboard" and Applications "Pipeline" for two months after the menu
       * was renamed, and the claims tab said "Past grantee claims" over a page
       * headed "Past grantees". The label is read from the source of the menu,
       * not copied here, so this cannot agree with a stale list of its own.
       */
      const menuLabel = MENU_LABELS.get(path.split('#')[0]);
      if (menuLabel) {
        truthy(`Shape ${name}: the header says "${menuLabel}", as the menu does`,
          shape.headerText.toLowerCase().includes(menuLabel.toLowerCase()));
      }
      check(`Shape ${name}: no badge has its text cut off`, shape.clippedBadges, []);
      check(`Shape ${name}: no console errors`, errors, []);
      await page.close();
      noReportsYet = false;
    }

    // ---- The organization page says the right thing ------------------------
    {
      const { page } = await startAt(browser, base, `/organizations/${ORG_ID}`);
      await page.locator('#sign-ins').waitFor({ timeout: 10_000 });
      const body = await page.locator('main').innerText();
      truthy('Org: does not tell staff to send an existing grantee to the claim page',
        !/claim their grant/i.test(body));
      truthy('Org: says what to do instead, with a button',
        await page.locator('.note-action').getByRole('button', { name: 'Check the address' }).isVisible());
      check('Org: one list of people, not "People" and "Who can sign in"',
        await page.getByRole('heading', { name: 'People', exact: true }).count(), 0);
      const signIns = await page.locator('#sign-ins').innerText();
      truthy('Org: the sign-in shows the person’s name and job', signIns.includes('Rosa Delgado')
        && signIns.includes('Executive Director'));
      truthy('Org: a contact who cannot sign in is listed once, under its own heading',
        // innerText carries the CSS uppercase, so compare case-blind.
        signIns.toLowerCase().includes('also on file, cannot sign in')
        && signIns.split('grants@bayouharbor.example.org').length === 2);
      await page.close();
    }

    // ---- A jumped-to heading is not drawn like a text field ----------------
    {
      /*
       * ARRIVING BY ADDRESS, not by a click. After a mouse click Chromium
       * does not treat programmatic focus as :focus-visible, so a version of
       * this check that clicked first passed with the bug in place. The
       * outline Adam saw was on a page opened from a link -- a fresh load,
       * where it does.
       */
      const { page } = await startAt(browser, base, '/reporting#email-grantees');
      await page.locator('#email-grantees').waitFor({ timeout: 10_000 });
      await page.waitForFunction(() => document.activeElement?.id === 'email-grantees-heading',
        null, { timeout: 6_000 }).catch(() => {});
      check('Focus: the heading it landed on has focus, for a screen reader',
        await page.evaluate(() => document.activeElement?.id), 'email-grantees-heading');
      check('Focus: and no outline box round it',
        await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'none');
      await page.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  if (failures) {
    console.log(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('\nall checks passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
