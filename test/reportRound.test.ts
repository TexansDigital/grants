/**
 * The report-round checklist on the Programs screen.
 *
 * WHAT THESE PROTECT. Each count is a step marked done or not on the screen
 * the Foundation works the round from. A count that includes a cancelled
 * grant, or misses a report sent back for revisions, ticks a step that is not
 * done -- a false green light on the one screen meant to say what is left.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { db, ctxFor, adminSession } from './helpers';
import { seedProgram } from '../src/seed/seedProgram';
import { INSPIRE_CHANGE } from '../src/seed/inspireChange';
import { newId } from '../src/lib/ids';
import { nowIso } from '../src/lib/time';
import { decideApplication } from '../src/lib/decisions';
import { createAwardFromDecision } from '../src/lib/awards';
import { buildReportForm } from '../src/lib/reportForm';
import { reportRoundStatus } from '../src/lib/reportRound';
import type { Session } from '../src/types';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();

let admin: Session;
let n = 0;
const ctx = () => ctxFor(admin);

beforeEach(async () => {
  const id = newId();
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO users (id, email, role, organization_id, is_active, created_at, updated_at)
       VALUES (?,?, 'admin', NULL, 1, ?, ?)`,
    )
    .bind(id, `round-admin-${crypto.randomUUID().slice(0, 8)}@example.org`, now, now)
    .run();
  admin = adminSession(id);
});

async function program() {
  const p = await seedProgram(db, ctx(), { ...INSPIRE_CHANGE, slug: `round-${++n}` });
  return { programId: p.programId, cycleId: Object.values(p.cycleIds)[0]!, appForm: p.formDefinitionIds.application! };
}

async function grant(
  p: Awaited<ReturnType<typeof program>>,
  opts: { contact?: boolean; cancelled?: boolean } = {},
) {
  const { contact = true, cancelled = false } = opts;
  const orgId = newId();
  const applicationId = newId();
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO organizations (id, legal_name, ein, status, created_at, updated_at)
       VALUES (?,?,?,'active',?,?)`,
    )
    .bind(orgId, `Invented Bayou ${++n}`, String(960000000 + n), now, now)
    .run();
  if (contact) {
    await db
      .prepare(
        `INSERT INTO users (id, email, role, organization_id, is_active, created_at, updated_at)
         VALUES (?,?, 'grantee', ?, 1, ?, ?)`,
      )
      .bind(newId(), `g-${crypto.randomUUID().slice(0, 8)}@example.org`, orgId, now, now)
      .run();
  }
  await db
    .prepare(
      `INSERT INTO applications (id, cycle_id, stage_id, organization_id, form_definition_id,
         status, submitted_at, project_title, created_at, updated_at)
       SELECT ?, ?, fd.stage_id, ?, fd.id, 'submitted', ?, ?, ?, ?
         FROM form_definitions fd WHERE fd.id = ?`,
    )
    .bind(applicationId, p.cycleId, orgId, now, `Project ${n}`, now, now, p.appForm)
    .run();
  await decideApplication(db, ctx(), admin, applicationId, { status: 'awarded' });
  const award = await createAwardFromDecision(db, ctx(), admin, applicationId, {
    awardedAmountCents: 1_000_000,
    termStart: iso(-30 * DAY),
    termEnd: iso(335 * DAY),
  });
  if (cancelled) {
    await db.prepare(`UPDATE awards SET status='cancelled' WHERE id=?`).bind(award.awardId).run();
  }
  return award.awardId;
}

async function period(
  awardId: string,
  opts: { status: string; dueInDays: number; formId: string | null; asked?: number },
) {
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO report_periods (id, award_id, label, period_type, due_date, opens_at,
         status, form_definition_id, reminder_count, created_at, updated_at)
       VALUES (?,?, '2025 grant update', 'final', ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(newId(), awardId, iso(opts.dueInDays * DAY), iso(-DAY), opts.status, opts.formId,
      opts.asked ?? 0, now, now)
    .run();
}

async function publishedForm(programId: string): Promise<string> {
  const form = await buildReportForm(db, ctx(), { programId });
  await db
    .prepare(`UPDATE form_definitions SET status='published', published_at=? WHERE id=?`)
    .bind(nowIso(), form.formDefinitionId)
    .run();
  return form.formDefinitionId;
}

describe('the report round, counted for the checklist', () => {
  it('is empty for a program nobody has asked anything of', async () => {
    const p = await program();
    const s = await reportRoundStatus(db, p.programId);
    expect(s.grants).toBe(0);
    expect(s.reports.total).toBe(0);
    expect(s.reports.nextDue).toBeNull();
    // No report form exists, so there is nothing to compare the metrics with.
    expect(s.metricsChangedSinceForm).toBeNull();
  });

  it('counts each state the checklist marks, and leaves a cancelled grant out', async () => {
    const p = await program();
    const formId = await publishedForm(p.programId);

    const a = await grant(p);
    const b = await grant(p);
    const c = await grant(p, { contact: false });
    const d = await grant(p);
    const e = await grant(p);
    const gone = await grant(p, { cancelled: true });

    await period(a, { status: 'open', dueInDays: 40, formId });                 // never emailed
    await period(b, { status: 'open', dueInDays: 20, formId, asked: 1 });       // emailed
    await period(c, { status: 'revisions_requested', dueInDays: 10, formId, asked: 2 });
    await period(d, { status: 'submitted', dueInDays: 40, formId, asked: 1 });
    await period(e, { status: 'accepted', dueInDays: 40, formId, asked: 1 });
    await period(gone, { status: 'open', dueInDays: 5, formId });               // cancelled grant

    const s = await reportRoundStatus(db, p.programId);
    expect(s.grants).toBe(5);
    expect(s.reports.total).toBe(5);
    expect(s.reports.owed).toBe(3);
    expect(s.reports.neverEmailed).toBe(1);
    expect(s.reports.waitingForForm).toBe(0);
    expect(s.reports.filed).toBe(1);
    expect(s.reports.accepted).toBe(1);
    expect(s.reports.organizationsWithNoContact).toBe(1);
    // The earliest OWED date, not the cancelled grant's 5 days.
    expect(s.reports.nextDue).toBe(iso(10 * DAY).slice(0, 10));
  });

  it('says a report with no form yet is waiting on the form, not on an email', async () => {
    const p = await program();
    const a = await grant(p);
    await period(a, { status: 'scheduled', dueInDays: 40, formId: null });
    const s = await reportRoundStatus(db, p.programId);
    expect(s.reports.waitingForForm).toBe(1);
    expect(s.reports.neverEmailed).toBe(0);
  });

  it('notices when the questions changed after the form was built', async () => {
    const p = await program();
    // The seed defines no metrics; one is enough to compare against.
    await db
      .prepare(
        `INSERT INTO metric_definitions (id, program_id, metric_key, label, metric_type,
           is_required, sort_order, status, created_at, updated_at)
         VALUES (?,?, 'people_served', 'How many people?', 'integer', 1, 1, 'active', ?, ?)`,
      )
      .bind(newId(), p.programId, iso(-60_000), iso(-60_000))
      .run();
    await publishedForm(p.programId);
    const before = await reportRoundStatus(db, p.programId);
    expect(before.metrics).toBe(1);
    expect(before.metricsChangedSinceForm).toBe(false);

    await db
      .prepare(`UPDATE metric_definitions SET updated_at = ? WHERE program_id = ?`)
      .bind(iso(60_000), p.programId)
      .run();
    expect((await reportRoundStatus(db, p.programId)).metricsChangedSinceForm).toBe(true);
  });

  it('does not count reports from another program', async () => {
    const p = await program();
    const q = await program();
    const formId = await publishedForm(q.programId);
    await period(await grant(q), { status: 'open', dueInDays: 30, formId });
    expect((await reportRoundStatus(db, p.programId)).reports.total).toBe(0);
    expect((await reportRoundStatus(db, q.programId)).reports.total).toBe(1);
  });
});
