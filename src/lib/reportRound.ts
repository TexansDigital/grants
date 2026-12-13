/**
 * Where a program's report round stands, for the checklist at the top of the
 * Programs screen.
 *
 * WHY THIS EXISTS. Collecting reports is five steps in a fixed order -- load
 * the grants, build the questions, publish them, ask the grantees, email them
 * -- and the Programs screen showed the controls for those steps in a
 * different order, none of them saying whether it had been done. A usability
 * review in 2026-12 put the owner's reaction plainly: "hardly anything helping
 * you understand what to do". Every fact the checklist needs was already in
 * the database; nothing gathered them.
 *
 * READ-ONLY. Counts, never rows: an organization name or an address does not
 * belong in a summary that sits on a configuration screen. Admin-only at the
 * route, like everything else on that screen that writes.
 *
 * WHAT COUNTS. Awards that are not deleted and not cancelled, and their report
 * periods that are not deleted -- the same exclusions the reminder run uses, so
 * "3 not emailed yet" here and the letters on the Reports screen are about the
 * same reports.
 */

import { GRANTEE_OWES } from './reportDue';

export interface ReportRoundStatus {
  /** Grants in this program that are live (not cancelled, not deleted). */
  grants: number;
  /**
   * True when the program's metrics were changed after its newest report form
   * was built -- the form would ask the old questions. Null when there is no
   * report form, or no metrics, to compare.
   */
  metricsChangedSinceForm: boolean | null;
  /** Active metrics: what a newly built form would ask. */
  metrics: number;
  /**
   * The newest report form, when it is a draft newer than anything published:
   * built and not yet read and published. Null otherwise. To do raises it,
   * because a draft nobody publishes is a round that silently never starts.
   */
  draftReportForm: { id: string; version: number } | null;
  reports: {
    /** Every report period on a live grant in this program. */
    total: number;
    /** The grantee still owes it: not yet filed, or sent back. */
    owed: number;
    /** Owed, fileable, and no letter about it has reached anybody. */
    neverEmailed: number;
    /** Owed, and there is no form for it yet: nothing to fill in. */
    waitingForForm: number;
    /** Filed and waiting on the Foundation. */
    filed: number;
    accepted: number;
    waived: number;
    /** Organizations that owe a report and have no active grantee account. */
    organizationsWithNoContact: number;
    /** The earliest due date among owed reports, YYYY-MM-DD, or null. */
    nextDue: string | null;
  };
}

export async function reportRoundStatus(
  db: D1Database,
  programId: string,
): Promise<ReportRoundStatus> {
  const owed = GRANTEE_OWES.map(() => '?').join(',');

  const grants = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM awards
        WHERE program_id = ? AND deleted_at IS NULL AND status <> 'cancelled'`,
    )
    .bind(programId)
    .first<{ n: number }>();

  const metrics = await db
    .prepare(
      `SELECT COUNT(*) AS n, MAX(updated_at) AS changed FROM metric_definitions
        WHERE program_id = ? AND deleted_at IS NULL AND status = 'active'`,
    )
    .bind(programId)
    .first<{ n: number; changed: string | null }>();

  const newestForm = await db
    .prepare(
      `SELECT MAX(created_at) AS built FROM form_definitions
        WHERE program_id = ? AND kind = 'report'`,
    )
    .bind(programId)
    .first<{ built: string | null }>();

  const draft = await db
    .prepare(
      `SELECT d.id, d.version FROM form_definitions d
        WHERE d.program_id = ? AND d.kind = 'report' AND d.status = 'draft'
          AND d.version > COALESCE((SELECT MAX(version) FROM form_definitions
                                     WHERE program_id = d.program_id AND kind = 'report'
                                       AND status = 'published'), 0)
        ORDER BY d.version DESC LIMIT 1`,
    )
    .bind(programId)
    .first<{ id: string; version: number }>();

  const r = await db
    .prepare(
      `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN rp.status IN (${owed}) THEN 1 ELSE 0 END) AS owed,
          SUM(CASE WHEN rp.status IN (${owed}) AND rp.form_definition_id IS NOT NULL
                    AND rp.reminder_count = 0 THEN 1 ELSE 0 END) AS neverEmailed,
          SUM(CASE WHEN rp.status IN (${owed}) AND rp.form_definition_id IS NULL
                   THEN 1 ELSE 0 END) AS waitingForForm,
          SUM(CASE WHEN rp.status = 'submitted' THEN 1 ELSE 0 END) AS filed,
          SUM(CASE WHEN rp.status = 'accepted' THEN 1 ELSE 0 END) AS accepted,
          SUM(CASE WHEN rp.status = 'waived' THEN 1 ELSE 0 END) AS waived,
          MIN(CASE WHEN rp.status IN (${owed}) THEN substr(rp.due_date, 1, 10) END) AS nextDue,
          COUNT(DISTINCT CASE WHEN rp.status IN (${owed}) AND NOT EXISTS (
              SELECT 1 FROM users u
               WHERE u.organization_id = w.organization_id AND u.role = 'grantee'
                 AND u.is_active = 1 AND u.deleted_at IS NULL)
            THEN w.organization_id END) AS organizationsWithNoContact
         FROM report_periods rp
         JOIN awards w ON w.id = rp.award_id AND w.deleted_at IS NULL
                      AND w.status <> 'cancelled'
        WHERE rp.deleted_at IS NULL AND w.program_id = ?`,
    )
    .bind(
      ...GRANTEE_OWES, ...GRANTEE_OWES, ...GRANTEE_OWES, ...GRANTEE_OWES,
      ...GRANTEE_OWES, programId,
    )
    .first<Record<string, number | string | null>>();

  const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

  return {
    grants: grants?.n ?? 0,
    metrics: metrics?.n ?? 0,
    draftReportForm: draft ? { id: draft.id, version: draft.version } : null,
    metricsChangedSinceForm:
      metrics?.changed && newestForm?.built ? metrics.changed > newestForm.built : null,
    reports: {
      total: num(r?.total),
      owed: num(r?.owed),
      neverEmailed: num(r?.neverEmailed),
      waitingForForm: num(r?.waitingForForm),
      filed: num(r?.filed),
      accepted: num(r?.accepted),
      waived: num(r?.waived),
      organizationsWithNoContact: num(r?.organizationsWithNoContact),
      nextDue: typeof r?.nextDue === 'string' ? r.nextDue : null,
    },
  };
}
