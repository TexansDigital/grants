/**
 * A report sent back for revisions.
 *
 * Until 2026-12 it reopened BLANK, and its files could not be resubmitted:
 * every one was refused as "could not be verified -- please upload the file
 * again". A grantee asked to change one sentence had to retype every answer
 * and re-upload every photo and video from their phone. Found by a debugging
 * review that reproduced it; this file is built from that reproduction.
 *
 * The existing submit tests missed it because they resubmit the full answer
 * set and never look at what the grantee is shown when the form reopens.
 */
import { env as testEnv } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import worker from '../src/index';
import { db, ctxFor, adminSession } from './helpers';
import { seedProgram } from '../src/seed/seedProgram';
import { INSPIRE_CHANGE } from '../src/seed/inspireChange';
import { buildReportForm } from '../src/lib/reportForm';
import { generateReportPeriods } from '../src/lib/reportPeriods';
import { requestReportRevisions } from '../src/lib/reportAdmin';
import { createSession, SESSION_COOKIE } from '../src/lib/sessions';
import { newId } from '../src/lib/ids';
import { nowIso } from '../src/lib/time';
import type { Env } from '../src/types';

const ORIGIN = 'https://applications.example.org';
const env = (): Env => ({
  ...(testEnv as unknown as Env),
  APPLICANT_BASE_URL: ORIGIN,
  R2_ACCESS_KEY_ID: 'x',
  R2_SECRET_ACCESS_KEY: 'y',
  R2_BUCKET_NAME: 'b',
  R2_ACCOUNT_ID: 'acct',
});

async function call(path: string, init: { method?: string; cookie?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { 'cf-connecting-ip': '203.0.113.10' };
  if (init.cookie) headers.cookie = init.cookie;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return worker.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
    env(),
    {} as ExecutionContext,
  );
}

let n = 0;
async function filedReport() {
  const adminCtx = ctxFor(adminSession());
  const p = await seedProgram(db, adminCtx, { ...INSPIRE_CHANGE, slug: `rev-${++n}` });
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO metric_definitions (id, program_id, metric_key, label, metric_type, unit,
         is_required, sort_order, status, promotes_to, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,'active',?,?,?)`,
    )
    .bind(newId(), p.programId, 'individuals_served', 'People', 'integer', 'people', 1, 10, null, now, now)
    .run();
  const form = await buildReportForm(db, adminCtx, { programId: p.programId });
  await db
    .prepare(`UPDATE form_definitions SET status='published', published_at=? WHERE id=?`)
    .bind(now, form.formDefinitionId)
    .run();

  const orgId = newId();
  await db
    .prepare(
      `INSERT INTO organizations (id, legal_name, ein, status, created_at, updated_at)
       VALUES (?,?,?,'active',?,?)`,
    )
    .bind(orgId, `Invented Revisions Org ${n}`, String(990000100 + n), now, now)
    .run();
  const awardId = newId();
  await db
    .prepare(
      `INSERT INTO awards (id, organization_id, program_id, awarded_amount_cents, awarded_at, status,
         source_system, source_reference, term_start, term_end, created_at, updated_at)
       VALUES (?,?,?,?,?,'active','spreadsheet',?,?,?,?,?)`,
    )
    .bind(awardId, orgId, p.programId, 2500000, now, `REV-${n}`,
      '2025-01-01T00:00:00.000Z', '2025-12-31T00:00:00.000Z', now, now)
    .run();
  await generateReportPeriods(db, adminCtx, awardId);

  const userId = newId();
  await db
    .prepare(
      `INSERT INTO users (id, email, role, organization_id, is_active, created_at, updated_at)
       VALUES (?,?,'grantee',?,1,?,?)`,
    )
    .bind(userId, `rev-${n}@example.org`, orgId, now, now)
    .run();
  const { sessionToken } = await createSession(env(), userId);
  const cookie = `${SESSION_COOKIE}=${sessionToken}`;
  const periodId = (await db
    .prepare(`SELECT id FROM report_periods WHERE award_id=? LIMIT 1`)
    .bind(awardId)
    .first<{ id: string }>())!.id;

  const up = await call(`/api/grantee/reports/${periodId}/uploads`, {
    method: 'POST', cookie,
    body: { fieldKey: 'supporting_files', filename: 'budget.pdf', mimeType: 'application/pdf', sizeBytes: 1000 },
  });
  expect(up.ok).toBe(true);
  const { attachmentId } = await up.json<{ attachmentId: string }>();

  const answers = {
    narrative: 'We ran a reading programme at three libraries.',
    metric_individuals_served: '412',
    supporting_files: [{ attachment_id: attachmentId, filename: 'budget.pdf' }],
  };
  await call(`/api/grantee/reports/${periodId}/draft`, { method: 'PATCH', cookie, body: { answers } });
  const filed = await call(`/api/grantee/reports/${periodId}/submit`, { method: 'POST', cookie, body: { answers } });
  expect(filed.ok).toBe(true);

  return { periodId, cookie, attachmentId, answers };
}

describe('a report sent back for revisions', () => {
  it('reopens with everything the grantee filed, not a blank form', async () => {
    const r = await filedReport();
    await requestReportRevisions(db, ctxFor(adminSession()), adminSession(), r.periodId,
      'Please break out the spend by site.');

    const back = await (await call(`/api/grantee/reports/${r.periodId}`, { cookie: r.cookie }))
      .json<{ report: { state: string }; answers: Record<string, unknown> }>();

    expect(back.report.state).toBe('changes_requested');
    // The exact values, not merely "something".
    expect(back.answers.narrative).toBe(r.answers.narrative);
    expect(back.answers.metric_individuals_served).toBe('412');
    expect(back.answers.supporting_files).toEqual(r.answers.supporting_files);
  });

  it('lets them change one answer and send it back, carrying the file forward', async () => {
    const r = await filedReport();
    await requestReportRevisions(db, ctxFor(adminSession()), adminSession(), r.periodId,
      'Please break out the spend by site.');

    // Only the answer they were asked about. Everything else comes from the
    // reopened draft -- including the file, which they do not upload again.
    const res = await call(`/api/grantee/reports/${r.periodId}/submit`, {
      method: 'POST', cookie: r.cookie,
      body: { answers: { narrative: 'Revised: spend by site is attached.' } },
    });
    expect(res.ok).toBe(true);
    const { reportSubmissionId } = await res.json<{ reportSubmissionId: string }>();

    // The file now belongs to the live version ...
    const file = await db
      .prepare(`SELECT parent_id FROM attachments WHERE id = ?`)
      .bind(r.attachmentId)
      .first<{ parent_id: string }>();
    expect(file?.parent_id).toBe(reportSubmissionId);

    // ... and the move is on the audit trail, so the earlier version's files
    // can still be reconstructed.
    const audit = await db
      .prepare(`SELECT after_json FROM audit_log WHERE action='report.submitted' AND entity_id = ?`)
      .bind(reportSubmissionId)
      .first<{ after_json: string }>();
    expect(JSON.parse(audit!.after_json).carried_forward_attachment_ids).toEqual([r.attachmentId]);

    // Both versions remain: nothing is overwritten.
    const versions = await db
      .prepare(`SELECT COUNT(*) AS n FROM report_submissions WHERE report_period_id = ?`)
      .bind(r.periodId)
      .first<{ n: number }>();
    expect(versions?.n).toBe(2);
  });
});
