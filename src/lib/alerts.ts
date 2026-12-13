/**
 * The nightly alert: tell an admin when something failed.
 *
 * WHY THIS EXISTS. Between 2026-10-09 and 2026-12-13 the system ran unattended
 * for 66 nights. On one of them the backup failed with a fatal error. It was
 * logged correctly -- under 14,691 scanner 404s -- and nobody saw it, because
 * nothing sends anything when a failure is logged, the Data health screen only
 * looks back seven days, and no staff member signed in for two months. Adam's
 * instruction: "add an alert to anything that could fail silently."
 *
 * THE RULE IS GENERIC ON PURPOSE. Every failure the system already knows about
 * is logged at `error` or `fatal`; this mails any of them, so a failure added
 * next year alerts without anyone remembering to wire it here. `warn` never
 * alerts -- that is where scanner noise and expected refusals live, and an
 * alert that fires daily for nothing is an alert people learn to delete.
 *
 * WHAT IT CANNOT CATCH, said plainly:
 *   - the nightly job not running at all. Nothing inside the system can report
 *     its own absence. That is what HEARTBEAT_URL is for (see index.ts): an
 *     outside service expects a ping and complains when it does not arrive.
 *   - Resend being down, which would take this message with it. The failure
 *     is logged and reported the next day; the heartbeat is the backstop.
 *   - a letter accepted by the provider that later bounced. That needs the
 *     provider's webhook, which is a separate piece of work.
 */

import type { Env, RequestContext } from '../types';
import { sendEmail, transportFor } from './email';
import { SYSTEM_ALERT, type SystemAlertLine } from './emailTemplates';
import { formatInZone } from './time';

/** KV key holding the instant the last digest was assembled. */
export const ALERT_CHECKED_KEY = 'alerts:last-checked';

/** A backup older than this is reported even if nothing logged an error. */
export const BACKUP_STALE_HOURS = 26;

/** Codes rendered as a sentence a non-developer can act on. */
const PLAIN: Record<string, string> = {
  BACKUP_FAILED: 'The nightly backup did not complete.',
  CRON_FAILED: 'A nightly job failed.',
  RETENTION_PURGE_FAILED: 'Files due for deletion were not deleted.',
  EMAIL_SEND_FAILED: 'An email could not be sent.',
  REPORT_REMINDER_NOT_DELIVERED: 'A report reminder was refused by the mail provider.',
  REPORT_REMINDER_FAILED: 'A report reminder could not be sent.',
  CONFIRMATION_EMAIL_FAILED: 'An application confirmation email could not be sent.',
  REPORT_CONFIRMATION_EMAIL_FAILED: 'A report confirmation email could not be sent.',
  SIGN_IN_LINK_NOT_SENT: 'A sign-in link could not be sent, so someone may be locked out.',
  ELIGIBILITY_EMAIL_NOT_SENT: 'An email to an applicant could not be sent.',
  CLAIM_RECEIPT_NOT_SENT: 'A past grantee did not get the receipt for their claim.',
  DECLINE_BATCH_ITEM_FAILED: 'A decline letter in a batch could not be sent.',
  DISPLAY_TIMEZONE_INVALID: 'The time zone setting is invalid, so dates may be wrong.',
  ALERT_DIGEST_FAILED: 'Yesterday’s alert email itself could not be built or sent.',
};

export interface AlertDigestResult {
  /** Lines of distinct failures found, plus one for a stale backup. */
  problems: number;
  /** Admin addresses the alert was sent to. Zero on a quiet day. */
  mailed: number;
}

export async function runAlertDigest(
  env: Env,
  ctx: RequestContext,
  now: Date = new Date(),
): Promise<AlertDigestResult> {
  const nowStr = now.toISOString();
  const defaultSince = new Date(now.getTime() - 24 * 3_600_000).toISOString();
  const since = (await env.SESSIONS.get(ALERT_CHECKED_KEY)) ?? defaultSince;

  const { results: rows } = await env.DB.prepare(
    `SELECT code, COUNT(*) AS n, MAX(created_at) AS last,
            (SELECT e2.message FROM error_log e2
              WHERE e2.code = e.code AND e2.severity IN ('error','fatal') AND e2.created_at > ?
              ORDER BY e2.created_at DESC LIMIT 1) AS detail
       FROM error_log e
      WHERE severity IN ('error','fatal') AND created_at > ?
      GROUP BY code
      ORDER BY MAX(CASE severity WHEN 'fatal' THEN 1 ELSE 0 END) DESC, n DESC`,
  )
    .bind(since, since)
    .all<{ code: string; n: number; last: string; detail: string | null }>();

  const zone = env.DISPLAY_TIMEZONE || 'America/Chicago';
  const lines: SystemAlertLine[] = (rows ?? []).map((r) => ({
    what: PLAIN[r.code] ?? 'Something failed that has no plain-language description yet.',
    code: r.code,
    count: r.n,
    lastDisplay: formatInZone(r.last, zone),
    detail: (r.detail ?? '').slice(0, 240),
  }));

  /*
   * A STALE BACKUP IS A PROBLEM EVEN WITH NO ERROR ROW. A backup that silently
   * stopped being attempted logs nothing at all, and the alert must not depend
   * on the failure being polite enough to announce itself.
   */
  const lastBackup = await env.DB.prepare(
    `SELECT MAX(created_at) AS at FROM audit_log WHERE action = 'data.exported'`,
  ).first<{ at: string | null }>();
  const staleMs = BACKUP_STALE_HOURS * 3_600_000;
  const backupWarning =
    lastBackup?.at == null
      ? 'No backup of the database has ever completed.'
      : now.getTime() - Date.parse(lastBackup.at) > staleMs
        ? `No backup has completed since ${formatInZone(lastBackup.at, zone)}.`
        : null;

  const problems = lines.length + (backupWarning ? 1 : 0);
  if (problems === 0) {
    await env.SESSIONS.put(ALERT_CHECKED_KEY, nowStr);
    return { problems: 0, mailed: 0 };
  }

  const { results: admins } = await env.DB.prepare(
    `SELECT id, email FROM users
      WHERE role = 'admin' AND is_active = 1 AND deleted_at IS NULL
      ORDER BY email`,
  ).all<{ id: string; email: string }>();

  const base = (env.STAFF_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const day = nowStr.slice(0, 10);
  let mailed = 0;
  for (const admin of admins ?? []) {
    const outcome = await sendEmail(
      env,
      ctx,
      {
        template: SYSTEM_ALERT,
        to: admin.email,
        // One a day per admin, however often the job runs.
        idempotencyKey: `system_alert:${admin.id}:${day}`,
        vars: { lines, backupWarning, reviewUrl: base ? `${base}/data-health` : null },
        context: { problems },
      },
      transportFor(env),
    );
    if (!outcome.deduplicated && (outcome.status === 'sent' || outcome.status === 'suppressed')) {
      mailed += 1;
    }
  }

  /*
   * Moved forward only after the letters have been attempted. If assembling
   * or sending throws, the window stays where it was and tomorrow's digest
   * reports the same failures again rather than losing them.
   */
  await env.SESSIONS.put(ALERT_CHECKED_KEY, nowStr);
  return { problems, mailed };
}
