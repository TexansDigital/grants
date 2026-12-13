/**
 * What is wrong with the data, right now.
 *
 * A worklist, not a report. Every row is something a person has to go and fix,
 * and the screen exists so that nobody discovers a grant with no W-9 in the
 * week finance is trying to pay it.
 *
 * READ-ONLY, DELIBERATELY. No mutations, so no audit rows -- see audit.ts on
 * why a write without one is not allowed here or anywhere. "Mark W-9 received"
 * from a list is a write to a financial record and wants its own confirmation
 * and its own audit row; it is not a checkbox on a triage screen.
 *
 * ADMIN ONLY. A reviewer is scoped to the applications assigned to them. This
 * shows every organization's award compliance and EIN state across every
 * program, which is exactly the aggregate a scoped role must not have.
 *
 * SEVERITY IS A CLAIM, NOT DECORATION.
 *   blocking       money or an obligation cannot move until this is fixed
 *   attention      wrong, or about to be, but nothing is stuck on it
 *   informational  expected states worth being able to see, not faults
 *
 * Each check is one statement, and they all go out in a single db.batch().
 * D1 is single-threaded, and twelve round trips to draw one screen would be
 * twelve chances for the screen to be internally inconsistent.
 */

import type { Session } from '../types';
import { AppError } from './errors';
import { findDuplicateCandidates } from './merge';
import { NEEDS_PERIODS_SQL } from './reportPeriods';
import { nowIso } from './time';

/** What a row points at. Defined beside where each kind opens. */
export type { HealthKind } from './healthLinks';
import type { HealthKind } from './healthLinks';

export type Severity = 'blocking' | 'attention' | 'informational';

export interface HealthRow {
  id: string;
  kind: HealthKind;
  /** Who it is about -- almost always the organization. */
  title: string;
  /** Enough to act on without opening anything. */
  detail: string;
  /**
   * Money stays integer cents all the way to the display edge, per CLAUDE.md.
   * Null where the row is not about an amount.
   */
  amountCents: number | null;
}

export interface HealthCheck {
  key: string;
  label: string;
  /** What a person should do about it, in one line. */
  guidance: string;
  severity: Severity;
  /** The true total, not the length of `rows`. */
  count: number;
  rows: HealthRow[];
  /** True when `count` exceeds what `rows` carries. */
  truncated: boolean;
}

export interface HealthReport {
  generatedAt: string;
  checks: HealthCheck[];
  /** Totals by severity, so the header can say it before the detail. */
  blocking: number;
  attention: number;
}

/**
 * How many rows travel with each check.
 *
 * The COUNT is always exact -- see the window function below -- so this caps
 * the payload, not the truth. At 25 to 100 awards a year a check that trips
 * fifty times is a systemic problem, and the fifty-first row will not be what
 * tells you that.
 */
export const ROWS_PER_CHECK = 50;

/**
 * An attachment is legitimately unclaimed while its draft is open. A week is
 * long past the point where that is the explanation.
 */
export const UNCLAIMED_AFTER_DAYS = 7;

function assertAdmin(session: Session): void {
  if (session.role !== 'admin') {
    throw new AppError('FORBIDDEN', 'Only an administrator can do that.', {
      internalMessage: `data health reached by role ${session.role}`,
      severity: 'warn',
    });
  }
}

/*
 * Organizations worth flagging.
 *
 * An organization that exists because somebody started a draft and wandered off
 * has no EIN, and that is not a data-health problem -- it is an empty account.
 * Flagging it buries the ones that matter. Only organizations that actually
 * submitted something or hold a grant are in scope.
 */
/**
 * How far back the recorded-errors check looks.
 *
 * A week, because this check answers "is something failing now" rather than
 * "what has ever gone wrong". A month of history would bury a job that started
 * failing on Tuesday under everything that failed in September.
 */
export const ERROR_WINDOW_DAYS = 7;

/**
 * What a row created while testing in production looks like.
 *
 * Deliberately narrow. These match the label somebody chose for a test row,
 * not any word that might turn up in a real charity's name: `'%demo%'` would
 * flag "Democracy Now", so the pattern is the whole phrase the demo loader
 * writes. A test row named like a real nonprofit is not findable by pattern
 * and is not what the check claims to catch -- it claims to catch the rows we
 * actually create, which have always been honestly labelled.
 *
 * Exported so the test pins the patterns rather than restating them.
 */
export const TEST_DATA_PATTERNS = {
  /** `awards.source_reference`, which an import or a manual test row sets. */
  reference: ['TEST-%', 'DEMO-%', '%-TEST', '%-DEMO'],
  /** `organizations.legal_name`, lowercased before comparison. */
  name: ['%not a real%', '%test org%', '%demo nonprofit%', '%sample nonprofit%'],
} as const;

const ERROR_WINDOW_START = (): string =>
  new Date(Date.now() - ERROR_WINDOW_DAYS * 86_400_000).toISOString();

const ORG_IN_PLAY = `(
  EXISTS (SELECT 1 FROM applications ap
           WHERE ap.organization_id = o.id
             AND ap.submitted_at IS NOT NULL
             AND ap.deleted_at IS NULL)
  OR EXISTS (SELECT 1 FROM awards aw
              WHERE aw.organization_id = o.id AND aw.deleted_at IS NULL)
)`;

/*
 * An organization doing something in Steward now: a submitted application,
 * or a grant made here rather than imported. The test that separates a past
 * grantee (nothing waits on their EIN) from a live one (an award does).
 */
const ORG_ACTIVE_IN_STEWARD = `(
  EXISTS (SELECT 1 FROM applications ap
           WHERE ap.organization_id = o.id
             AND ap.submitted_at IS NOT NULL
             AND ap.deleted_at IS NULL)
  OR EXISTS (SELECT 1 FROM awards aw
              WHERE aw.organization_id = o.id AND aw.deleted_at IS NULL
                AND aw.source_system IS NULL)
)`;

interface CheckSpec {
  key: string;
  label: string;
  guidance: string;
  severity: Severity;
  kind: HealthKind;
  sql: string;
  binds: unknown[];
  row: (r: Record<string, unknown>) => Omit<HealthRow, 'kind'>;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);

/**
 * `COUNT(*) OVER ()` rather than a second COUNT query.
 *
 * SQLite applies LIMIT last, after window functions, so every returned row
 * carries the size of the FULL result set. One statement per check instead of
 * two, and no chance of the count and the rows disagreeing because something
 * changed between them. A test pins this, because it is the sort of thing that
 * looks like an implementation detail right up until the header says 3 and the
 * list has 50 entries.
 */
function specs(now: string): CheckSpec[] {
  const unclaimedBefore = new Date(
    Date.parse(now) - UNCLAIMED_AFTER_DAYS * 86400_000,
  ).toISOString();

  const award = (where: string) => `
    SELECT a.id            AS id,
           o.legal_name    AS legal_name,
           a.awarded_amount_cents AS cents,
           a.awarded_at    AS awarded_at,
           a.term_start    AS term_start,
           a.term_end      AS term_end,
           a.source_system AS source_system,
           COUNT(*) OVER () AS match_count
      FROM awards a
      JOIN organizations o ON o.id = a.organization_id
     WHERE a.deleted_at IS NULL AND ${where}
     ORDER BY a.awarded_at DESC
     LIMIT ?`;

  const org = (where: string) => `
    SELECT o.id          AS id,
           o.legal_name  AS legal_name,
           o.ein         AS ein,
           o.ein_verified_name AS verified_name,
           COUNT(*) OVER () AS match_count
      FROM organizations o
     WHERE o.deleted_at IS NULL AND o.status = 'active'
       AND ${ORG_IN_PLAY} AND ${where}
     ORDER BY o.legal_name
     LIMIT ?`;

  return [
    // ---- blocking ---------------------------------------------------------
    {
      /*
       * ROWS THAT EXIST ONLY BECAUSE SOMEBODY TESTED IN PRODUCTION.
       *
       * Two awards were created by hand while walking the flow -- an
       * end-to-end claim test and a demo CSV row -- and both sat in production
       * for days. They were honestly labelled, which is the only reason they
       * were findable at all, and they were still invisible, because nothing
       * read for them.
       *
       * WHY THAT IS NOT COSMETIC. "Ask past grantees for an update" selects
       * every award that is active or completed, has term dates, and has no
       * report period. The demo row qualified. The count in the confirm dialog
       * was the only thing between a fake row and a real nonprofit's inbox,
       * and a count is read by a human in a hurry. The other test row carried
       * a report period marked 'accepted', which Impact counts in its
       * reporting-coverage figure -- a number that goes into a board paper.
       *
       * BLOCKING, because the failure modes are an email to a stranger and a
       * wrong figure in a document, and because clearing it is one scoped
       * script (scripts/sql/remove-test-data.sql).
       */
      key: 'test_data_present',
      label: 'Test and demo rows still in the database',
      guidance:
        'These were created while testing the system, not by a nonprofit. Until they ' +
        'are removed they are counted when grantees are asked for an update, and in ' +
        'the reporting figures. Ask for them to be cleared before the next send.',
      severity: 'blocking',
      kind: 'award',
      sql: `
        SELECT a.id              AS id,
               o.legal_name      AS legal_name,
               a.awarded_amount_cents AS cents,
               a.source_reference AS source_reference,
               COUNT(*) OVER ()  AS match_count
          FROM awards a
          JOIN organizations o ON o.id = a.organization_id
         WHERE a.deleted_at IS NULL
           AND o.deleted_at IS NULL
           AND (
             ${TEST_DATA_PATTERNS.reference
               .map(() => 'upper(COALESCE(a.source_reference, \'\')) LIKE ?')
               .join(' OR ')}
             OR ${TEST_DATA_PATTERNS.name
               .map(() => 'lower(o.legal_name) LIKE ?')
               .join(' OR ')}
           )
         ORDER BY a.created_at DESC
         LIMIT ?`,
      binds: [
        ...TEST_DATA_PATTERNS.reference,
        ...TEST_DATA_PATTERNS.name,
        ROWS_PER_CHECK,
      ],
      row: (r) => ({
        id: str(r.id),
        title: str(r.legal_name),
        detail: str(r.source_reference)
          ? `reference ${str(r.source_reference)}`
          : 'name looks like test data',
        amountCents: num(r.cents),
      }),
    },
    {
      key: 'award_no_w9',
      label: 'Active grants with no W-9',
      guidance: 'Finance cannot disburse without one. Collect it at acceptance.',
      severity: 'blocking',
      kind: 'award',
      sql: award(`a.status = 'active' AND a.w9_received_at IS NULL`),
      binds: [ROWS_PER_CHECK],
      row: (r) => ({
        id: str(r.id),
        title: str(r.legal_name),
        detail: `awarded ${str(r.awarded_at).slice(0, 10)}`,
        amountCents: num(r.cents),
      }),
    },
    {
      /*
       * A NONPROFIT WE TRIED TO EMAIL AND COULD NOT REACH.
       *
       * `email_messages` has recorded `failed` and `suppressed` since 0007,
       * with the error code the provider gave, and until this check nothing in
       * the system read that table. Not a screen, not a job, not a check. So a
       * grantee whose magic link bounced was recorded correctly and surfaced
       * nowhere: they are told "a link is on its way" (deliberately neutral,
       * so nobody can probe which addresses exist), the report goes overdue,
       * the nightly reminder bounces the same way, and the compliance desk
       * shows a red row nobody caused.
       *
       * BLOCKING, because a grantee who cannot receive mail cannot sign in,
       * and a grantee who cannot sign in cannot file anything. No amount of
       * chasing inside this system reaches them.
       *
       * Only the LATEST attempt counts. A bounce followed by a successful send
       * -- a corrected address, a mailbox emptied -- is a solved problem, and
       * listing it would train somebody to ignore the check.
       */
      key: 'email_undeliverable',
      label: 'Grantees we tried to email and could not reach',
      guidance:
        'The provider refused the message. Check the address under Who can sign in on the ' +
        'organization page, and change it there if it is wrong; nothing automated in this ' +
        'system will reach them until it is fixed.',
      severity: 'blocking',
      kind: 'organization',
      sql: `
        SELECT o.id AS id,
               o.legal_name AS legal_name,
               m.to_email AS to_email,
               m.error_code AS error_code,
               m.created_at AS created_at,
               COUNT(*) OVER () AS match_count
          FROM email_messages m
          JOIN users u ON u.email = m.to_email AND u.deleted_at IS NULL
          JOIN organizations o ON o.id = u.organization_id AND o.deleted_at IS NULL
         WHERE m.status = 'failed'
           AND o.deleted_at IS NULL
           AND ${ORG_IN_PLAY}
           /* Nothing has got through to this address since. */
           AND NOT EXISTS (
                 SELECT 1 FROM email_messages later
                  WHERE later.to_email = m.to_email
                    AND later.status = 'sent'
                    AND later.created_at > m.created_at)
         GROUP BY o.id
         ORDER BY MAX(m.created_at) DESC
         LIMIT ?`,
      binds: [ROWS_PER_CHECK],
      row: (r) => ({
        id: str(r.id),
        title: str(r.legal_name),
        detail:
          `${str(r.to_email)} — ${str(r.error_code) || 'refused'}, ` +
          `last tried ${str(r.created_at).slice(0, 10)}`,
        // Not about an amount.
        amountCents: null,
      }),
    },
    {
      /*
       * WHAT THE SYSTEM WROTE DOWN ABOUT ITSELF AND NOBODY READ.
       *
       * `error_log` has twelve write sites and, until this check, zero reads.
       * Nothing queried it: no screen, no job, no export. So every diagnosis
       * it holds -- a cron job that died, a reminder a provider refused, a
       * file that could not be destroyed on its retention date -- was written
       * carefully and seen by nobody.
       *
       * The cron handler's own comment gives the game away: it rethrows at the
       * end of a run so Cloudflare marks it failed "rather than only in a log
       * table somebody has to think to read". That was true of this table, and
       * it was written by somebody who then kept logging to it.
       *
       * ATTENTION rather than blocking. A single INTERNAL from one request is
       * not a reason to hold a launch; a pattern of them is a reason to look.
       * The conditions that genuinely stop a grantee being reached have their
       * own blocking checks above.
       *
       * `warn` is left out on purpose. REPORT_REMINDER_NO_CONTACT is a warn
       * and is already a visible state on the organization page -- repeating
       * it here would make this list long enough to stop being read, which is
       * how a check becomes decoration.
       */
      key: 'recorded_errors',
      label: 'Errors the system recorded in the last week',
      guidance:
        'Grouped by code, newest first. These are diagnoses nothing else surfaces; ' +
        'a code repeating every night is a job that is failing every night.',
      severity: 'attention',
      kind: 'system',
      sql: `
        SELECT e.code AS id,
               e.code AS code,
               COUNT(*) AS times,
               MAX(e.created_at) AS latest,
               /* The newest message for this code, which is the one to read. */
               (SELECT m.message FROM error_log m
                 WHERE m.code = e.code AND m.severity IN ('error', 'fatal')
                 ORDER BY m.created_at DESC LIMIT 1) AS message,
               COUNT(*) OVER () AS match_count
          FROM error_log e
         WHERE e.severity IN ('error', 'fatal')
           AND e.created_at >= ?
         GROUP BY e.code
         ORDER BY MAX(e.created_at) DESC
         LIMIT ?`,
      binds: [ERROR_WINDOW_START(), ROWS_PER_CHECK],
      row: (r) => ({
        id: str(r.id),
        title: str(r.code),
        detail:
          `${num(r.times) ?? 0} time${num(r.times) === 1 ? '' : 's'}, ` +
          `last ${str(r.latest).slice(0, 16).replace('T', ' ')} — ` +
          // Capped: a stack-adjacent message can run to a paragraph, and this
          // is a list to scan rather than a place to debug.
          `${str(r.message).slice(0, 160)}`,
        amountCents: null,
      }),
    },
    {
      key: 'award_no_agreement',
      label: 'Active grants with no signed agreement',
      guidance: 'The grant is live and nothing is signed for it.',
      severity: 'blocking',
      kind: 'award',
      sql: award(`a.status = 'active' AND a.agreement_signed_at IS NULL`),
      binds: [ROWS_PER_CHECK],
      row: (r) => ({
        id: str(r.id),
        title: str(r.legal_name),
        detail: `awarded ${str(r.awarded_at).slice(0, 10)}`,
        amountCents: num(r.cents),
      }),
    },
    {
      /*
       * The silent one. A grant with a term and no report periods is a grantee
       * nobody will ever ask for a report, and nothing anywhere else in the
       * system will ever mention it -- the compliance desk lists periods, and
       * this award has none to list.
       */
      key: 'award_no_report_periods',
      label: 'Grants that will never be asked to report',
      guidance:
        'Term dates are set but no report periods exist, so no report is ever due. ' +
        'Reporting has a button that creates them.',
      severity: 'blocking',
      kind: 'award',
      /*
       * The predicate comes from reportPeriods.ts, which is also what the
       * generator acts on. Two copies would drift, and the first anyone would
       * know is this screen saying seven beside a button that fixes five.
       * NEEDS_PERIODS_SQL already carries `a.deleted_at IS NULL`; award()
       * repeats it harmlessly.
       */
      sql: award(NEEDS_PERIODS_SQL),
      binds: [ROWS_PER_CHECK],
      row: (r) => ({
        id: str(r.id),
        title: str(r.legal_name),
        detail: `term ${str(r.term_start).slice(0, 10)} to ${str(r.term_end).slice(0, 10)}`,
        amountCents: num(r.cents),
      }),
    },
    {
      key: 'report_period_no_form',
      label: 'Report obligations with no form',
      guidance:
        'The grantee cannot file. Publishing a report form attaches it to these.',
      severity: 'blocking',
      kind: 'report_period',
      sql: `
        SELECT rp.id AS id,
               o.legal_name AS legal_name,
               rp.label AS label,
               rp.due_date AS due_date,
               COUNT(*) OVER () AS match_count
          FROM report_periods rp
          JOIN awards a ON a.id = rp.award_id
          JOIN organizations o ON o.id = a.organization_id
         WHERE rp.deleted_at IS NULL
           AND rp.form_definition_id IS NULL
           AND rp.status NOT IN ('accepted','waived')
           AND a.deleted_at IS NULL
         ORDER BY rp.due_date
         LIMIT ?`,
      binds: [ROWS_PER_CHECK],
      row: (r) => ({
        id: str(r.id),
        title: str(r.legal_name),
        detail: `${str(r.label)}, due ${str(r.due_date).slice(0, 10)}`,
        amountCents: null,
      }),
    },
    {
      key: 'organization_no_ein',
      label: 'Organizations with no EIN',
      guidance: 'Required before an award. These have applied, or hold a grant made in Steward.',
      severity: 'blocking',
      kind: 'organization',
      sql: org(`(o.ein IS NULL OR o.ein = '') AND ${ORG_ACTIVE_IN_STEWARD}`),
      binds: [ROWS_PER_CHECK],
      row: (r) => ({
        id: str(r.id),
        title: str(r.legal_name),
        detail: 'no EIN on record',
        amountCents: null,
      }),
    },

    // ---- attention --------------------------------------------------------
    {
      /*
       * PAST GRANTEES WITH NO EIN ARE NOT BLOCKING ANYTHING (2026-12).
       *
       * Every 2025 grantee was imported from a spreadsheet with no EIN, so all
       * thirteen sat under "blocking" -- the top of the page, in red -- on the
       * week the only job was to ask them for a report, which needs no EIN.
       * Nothing is waiting on these: the money went out months ago. It becomes
       * blocking again the moment they apply or are awarded through Steward,
       * via the check above.
       */
      key: 'organization_no_ein_past',
      label: 'Past grantees with no EIN',
      guidance:
        'Imported grants only, already paid, so nothing is held up. Add the EIN from their ' +
        'organization page when you have it; it is needed before their next award.',
      severity: 'attention',
      kind: 'organization',
      sql: org(`(o.ein IS NULL OR o.ein = '') AND NOT ${ORG_ACTIVE_IN_STEWARD}`),
      binds: [ROWS_PER_CHECK],
      row: (r) => ({
        id: str(r.id),
        title: str(r.legal_name),
        detail: 'no EIN on record',
        amountCents: null,
      }),
    },
    {
      key: 'ein_unverified',
      label: 'EINs never checked against the IRS file',
      guidance: 'A mismatch is a flag for a human, never an automatic rejection.',
      severity: 'attention',
      kind: 'organization',
      sql: org(`o.ein IS NOT NULL AND o.ein <> '' AND o.ein_verified_at IS NULL`),
      binds: [ROWS_PER_CHECK],
      row: (r) => ({
        id: str(r.id),
        title: str(r.legal_name),
        detail: `EIN ${str(r.ein)}, never verified`,
        amountCents: null,
      }),
    },
    {
      /*
       * Names legitimately differ -- a DBA, a recent legal change, an IRS file
       * that lags. This is a prompt to look, which is why it is `attention`
       * and not `blocking`, and why the comparison is deliberately crude.
       */
      key: 'ein_name_mismatch',
      label: 'Legal name differs from the IRS record',
      guidance: 'Often a DBA or a lagging IRS file. Worth one look each.',
      severity: 'attention',
      kind: 'organization',
      /*
       * `IS NOT NULL` is redundant and stays anyway. SQL's three-valued logic
       * already excludes a NULL verified name -- NULL <> 'x' is NULL, not true
       * -- so removing the guard changes no result, and a mutation run
       * confirmed it as equivalent rather than as a gap. It is kept because
       * the next person to edit this predicate should not have to know that
       * rule to see that an un-fetched name is deliberately not a mismatch.
       */
      sql: org(
        `o.ein_verified_name IS NOT NULL
         AND lower(trim(o.ein_verified_name)) <> lower(trim(o.legal_name))`,
      ),
      binds: [ROWS_PER_CHECK],
      row: (r) => ({
        id: str(r.id),
        title: str(r.legal_name),
        detail: `IRS says "${str(r.verified_name)}"`,
        amountCents: null,
      }),
    },
    {
      key: 'award_no_term',
      label: 'Grants with no term dates',
      guidance: 'Report periods cannot be generated until these are set.',
      severity: 'attention',
      kind: 'award',
      sql: award(
        `a.status IN ('pending','active')
         AND (a.term_start IS NULL OR a.term_end IS NULL)`,
      ),
      binds: [ROWS_PER_CHECK],
      row: (r) => ({
        id: str(r.id),
        title: str(r.legal_name),
        detail: `awarded ${str(r.awarded_at).slice(0, 10)}, no term`,
        amountCents: num(r.cents),
      }),
    },
    {
      key: 'award_no_media_release',
      label: 'Active grants with no media release',
      guidance: 'Needed before the grant appears in anything public.',
      severity: 'attention',
      kind: 'award',
      sql: award(`a.status = 'active' AND a.media_release_at IS NULL`),
      binds: [ROWS_PER_CHECK],
      row: (r) => ({
        id: str(r.id),
        title: str(r.legal_name),
        detail: `awarded ${str(r.awarded_at).slice(0, 10)}`,
        amountCents: num(r.cents),
      }),
    },

    // ---- informational ----------------------------------------------------
    {
      /*
       * DECISIONS.md 25: removing a file before submit unclaims the row rather
       * than deleting it, and said the orphans would accumulate. This is where
       * that shows up, rather than in a surprise storage bill.
       */
      key: 'unclaimed_attachments',
      label: 'Uploaded files attached to nothing',
      guidance: `Normal while a draft is open; these are over ${UNCLAIMED_AFTER_DAYS} days old.`,
      severity: 'informational',
      kind: 'attachment',
      sql: `
        SELECT at.id AS id,
               at.filename AS filename,
               COALESCE(o.legal_name, '(no organization)') AS legal_name,
               at.uploaded_at AS uploaded_at,
               at.size_bytes AS size_bytes,
               COUNT(*) OVER () AS match_count
          FROM attachments at
          LEFT JOIN organizations o ON o.id = at.organization_id
         WHERE at.deleted_at IS NULL
           AND at.parent_id IS NULL
           AND at.uploaded_at < ?
         ORDER BY at.uploaded_at
         LIMIT ?`,
      binds: [unclaimedBefore, ROWS_PER_CHECK],
      row: (r) => ({
        id: str(r.id),
        title: str(r.legal_name),
        detail: `${str(r.filename)}, uploaded ${str(r.uploaded_at).slice(0, 10)}`,
        amountCents: null,
      }),
    },
    {
      /*
       * The schema guarantees these can be explained: an award carries
       * `application_id IS NOT NULL OR source_system IS NOT NULL`, so a grant
       * with no application always says where it came from instead.
       */
      key: 'award_no_application',
      label: 'Grants with no application behind them',
      guidance: 'Expected for imported history. Not a fault.',
      severity: 'informational',
      kind: 'award',
      sql: award(`a.application_id IS NULL`),
      binds: [ROWS_PER_CHECK],
      row: (r) => ({
        id: str(r.id),
        title: str(r.legal_name),
        detail: `from ${str(r.source_system) || 'an unnamed source'}, awarded ${str(r.awarded_at).slice(0, 10)}`,
        amountCents: num(r.cents),
      }),
    },
  ];
}

/**
 * Run every check and return them in severity order.
 *
 * Checks that trip nothing are KEPT, with a count of zero. A health screen that
 * hides its passing checks cannot be read as "and these were looked at" -- the
 * absence of a row becomes ambiguous between clean and not-run.
 */
/**
 * What R2 is holding, and what that costs.
 *
 * WHY IT IS ON THIS SCREEN. Storage is the one line of this system's running
 * cost that grows on its own, and the two things that make it grow are both
 * invisible from anywhere else: nothing rate-limits how many presigned upload
 * URLs an authenticated organization can mint, and report attachments -- now
 * including video -- have no retention clock at all. Application documents do;
 * report media does not.
 *
 * A NUMBER, NOT AN ALARM. Ten dollars a month is the whole platform's target
 * and R2 is pennies of it, so this exists to be looked at rather than to fire.
 * At $0.015 per GB-month, five dollars is 333 GB -- around sixteen hundred
 * full-size videos, which is not a number this Foundation reaches by accident.
 * If it ever does, something is wrong upstream and the fix is there, not here.
 *
 * COUNTED FROM THE DATABASE, not from R2. `size_bytes` is what the uploader
 * declared and what the Worker signed for, so this is what SHOULD be in the
 * bucket. A real reconciliation needs a bucket listing, which is a different
 * job; the two disagreeing would itself be a finding.
 */
export interface StorageUsage {
  /** Bytes on rows that have not been purged. */
  totalBytes: number;
  /** The same, split by what the file is attached to. */
  byParent: { parentType: string; files: number; bytes: number }[];
  /*
   * Bytes on report attachments that carry NO deletion date -- the part
   * nothing will ever remove on its own.
   *
   * Computed from purge_due_at rather than from the parent type, which is what
   * it used to read. The two agreed while report files had no retention path
   * at all; they stop agreeing the moment REPORT_RETENTION_DAYS is set, and a
   * figure that kept counting documents with a deletion date would overstate
   * the permanent footprint forever.
   */
  unretainedBytes: number;
  /**
   * Photographs and video specifically.
   *
   * Broken out because it is the number that answers "what is this actually
   * going to cost". A financial statement is under a megabyte; three minutes
   * of phone video is two hundred. Media is also never scheduled for deletion
   * by design -- see recomputeReportDueDates -- so this figure only ever grows
   * until somebody decides otherwise.
   */
  mediaBytes: number;
  mediaFiles: number;
  /** US dollars per month, at R2's published storage rate. */
  estimatedMonthlyUsd: number;
  /** True once the estimate passes the figure worth a conversation. */
  overWatchThreshold: boolean;
}

/** $0.015 per GB-month. Egress is free on R2, which is why it is not here. */
const R2_USD_PER_GB_MONTH = 0.015;
/** The figure worth surfacing, not a limit anything enforces. */
export const STORAGE_WATCH_USD = 5;

export async function storageUsage(
  db: D1Database,
  session: Session,
): Promise<StorageUsage> {
  assertAdmin(session);
  const { results } = await db
    .prepare(
      `SELECT parent_type, COUNT(*) AS files, COALESCE(SUM(size_bytes), 0) AS bytes
         FROM attachments
        WHERE deleted_at IS NULL AND purged_at IS NULL
        GROUP BY parent_type
        ORDER BY bytes DESC`,
    )
    .all<{ parent_type: string | null; files: number; bytes: number }>();

  const byParent = (results ?? []).map((r) => ({
    parentType: r.parent_type ?? 'unclaimed',
    files: Number(r.files),
    bytes: Number(r.bytes),
  }));
  const totalBytes = byParent.reduce((n, r) => n + r.bytes, 0);

  const unretained = await db
    .prepare(
      `SELECT COALESCE(SUM(size_bytes), 0) AS bytes
         FROM attachments
        WHERE parent_type = 'report_submission'
          AND purge_due_at IS NULL
          AND purged_at IS NULL
          AND deleted_at IS NULL`,
    )
    .first<{ bytes: number }>();

  const media = await db
    .prepare(
      `SELECT COUNT(*) AS files, COALESCE(SUM(size_bytes), 0) AS bytes
         FROM attachments
        WHERE purged_at IS NULL
          AND deleted_at IS NULL
          AND (mime_type LIKE 'image/%' OR mime_type LIKE 'video/%')`,
    )
    .first<{ files: number; bytes: number }>();

  const unretainedBytes = Number(unretained?.bytes ?? 0);
  const estimatedMonthlyUsd = (totalBytes / (1024 ** 3)) * R2_USD_PER_GB_MONTH;

  return {
    totalBytes,
    byParent,
    unretainedBytes,
    mediaBytes: Number(media?.bytes ?? 0),
    mediaFiles: Number(media?.files ?? 0),
    // Rounded to cents for display; compared before rounding, so a figure
    // that displays as $5.00 having been $4.996 does not read as over.
    estimatedMonthlyUsd: Math.round(estimatedMonthlyUsd * 100) / 100,
    overWatchThreshold: estimatedMonthlyUsd >= STORAGE_WATCH_USD,
  };
}

export async function dataHealth(
  db: D1Database,
  session: Session,
  /*
   * `only` runs a subset of the checks -- the same SQL, so a screen borrowing
   * one finding (To do reads email_undeliverable) cannot drift from what Data
   * health says about it.
   */
  opts: { now?: string; only?: string[] } = {},
): Promise<HealthReport> {
  assertAdmin(session);
  const now = opts.now ?? nowIso();
  const list = specs(now).filter((s) => !opts.only || opts.only.includes(s.key));

  const results = await db.batch<Record<string, unknown>>(
    list.map((s) => db.prepare(s.sql).bind(...s.binds)),
  );

  const checks: HealthCheck[] = list.map((spec, i) => {
    const rows = results[i]?.results ?? [];
    const first = rows[0];
    const count = first && typeof first.match_count === 'number' ? first.match_count : 0;
    return {
      key: spec.key,
      label: spec.label,
      guidance: spec.guidance,
      severity: spec.severity,
      count,
      rows: rows.map((r) => ({ kind: spec.kind, ...spec.row(r) })),
      truncated: count > rows.length,
    };
  });

  /*
   * Duplicates are not a query here. findDuplicateCandidates already holds the
   * matching rules -- normalised names, EIN grouping, the merge-target walk --
   * and a second, simpler copy of them on this screen would drift from the one
   * the merge tool actually uses, and disagree with it in front of somebody
   * about to merge two records.
   */
  if (!opts.only || opts.only.includes('duplicate_organizations')) {
  const duplicates = await findDuplicateCandidates(db, session, { limit: ROWS_PER_CHECK });
  checks.push({
    key: 'duplicate_organizations',
    label: 'Possible duplicate organizations',
    guidance: 'Merge reunites a grantee with the grants and reports they hold.',
    severity: 'informational',
    count: duplicates.length,
    rows: duplicates.map((g) => ({
      id: g.organizations[0]?.id ?? '',
      kind: 'organization' as const,
      title: g.organizations.map((o) => o.legalName).join(' · '),
      detail: g.reason === 'same_ein' ? `same EIN ${g.key}` : 'similar name',
      amountCents: null,
    })),
    truncated: false,
  });
  }

  const RANK: Record<Severity, number> = { blocking: 0, attention: 1, informational: 2 };
  checks.sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.key.localeCompare(b.key));

  const total = (s: Severity) =>
    checks.filter((c) => c.severity === s).reduce((n, c) => n + c.count, 0);

  return {
    generatedAt: now,
    checks,
    blocking: total('blocking'),
    attention: total('attention'),
  };
}
