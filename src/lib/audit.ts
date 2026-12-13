/**
 * Audit logging.
 *
 * Every write touching an application status, score, decision, award, or
 * payment produces an audit row: actor, timestamp, entity, before, after.
 * Append-only, enforced by triggers in migration 0001.
 *
 * THE IMPORTANT DESIGN POINT:
 *
 * D1 has no interactive transactions. You cannot BEGIN, read, branch, write,
 * and COMMIT over HTTP. The only atomic unit is `db.batch()`, which runs a
 * precomputed list of statements as one transaction.
 *
 * So `auditStatement()` returns a D1PreparedStatement rather than performing a
 * write. The caller puts it in the SAME batch as the mutation it describes.
 * That is what makes "every write produces an audit row" true under failure:
 * either both land or neither does. A helper that wrote the audit row
 * separately would produce silent drift the first time a batch failed halfway.
 *
 * `writeAudit()` exists for the genuinely standalone case (a login, an export)
 * where there is no accompanying mutation.
 */

import type { RequestContext } from '../types';
import { newId } from './ids';
import { nowIso } from './time';
import { redact } from './errors';

/**
 * Stable action verbs. Kept as a union so a typo becomes a type error rather
 * than an audit trail you cannot query.
 */
export type AuditAction =
  // applications
  | 'application.created'
  | 'application.answer_saved'
  | 'application.submitted'
  | 'application.withdrawn'
  | 'application.status_changed'
  | 'application.decided'
  // The applicant was TOLD. Separate from the decision on purpose: a decision
  // is recorded the moment it is made, and communicated when a human chooses
  // to. Until then the applicant's portal shows 'under_review'.
  | 'decision.communicated'
  | 'application.internal_note_changed'
  // refused a new application because a grant report is still outstanding
  | 'application.blocked_by_compliance'
  // organizations
  | 'organization.created'
  /*
   * Removing junk. Registration is open, so an organization can be created by
   * anybody who fills in the eligibility screen, and the Foundation clears out
   * the fakes. Soft always: `removed` is a deleted_at stamp with a reason, and
   * `restored` undoes exactly what one removal took.
   */
  | 'organization.removed'
  | 'organization.restored'
  | 'application.removed'
  | 'organization.updated'
  | 'organization.merged'
  | 'contact.created'
  | 'contact.updated'
  | 'organization.ein_verified'
  // forms
  | 'form_definition.created'
  | 'form_definition.published'
  | 'form_definition.retired'
  | 'form_definition.version_created'
  // a draft report form written in one act from a program's metric definitions
  | 'form_definition.scaffolded'
  // impact metrics, imported from a program's own spreadsheet
  | 'metric_definition.created'
  | 'metric_definition.updated'
  | 'metric_definition.retired'
  // programs and cycles
  | 'program.created'
  | 'program_stage.created'
  | 'form_section.created'
  | 'form_field.created'
  | 'program.updated'
  | 'cycle.created'
  | 'cycle.updated'
  | 'cycle.opened'
  | 'cycle.closed'
  // rubrics
  | 'rubric.created'
  | 'rubric.published'
  | 'rubric.retired'
  | 'rubric.criterion_changed'
  // reviews
  | 'review.assigned'
  | 'review.unassigned'
  | 'review.conflict_declared'
  /*
   * An admin recorded that a declared conflict is not one. A second event
   * beside the declaration, never a replacement for it: 0023 keeps
   * `conflict_declared_at` and its note, because what a conflict-of-interest
   * trail is for is answering what was disclosed AND what was done about it.
   */
  | 'review.conflict_cleared'
  | 'review.recused'
  | 'review.score_saved'
  | 'review.completed'
  // A reviewer taking their own submitted review back, before any decision.
  | 'review.reopened'
  // awards and payments
  | 'award.created'
  | 'award.amended'
  /*
   * Recording what a grant was FOR, which is not an amendment. `award.amended`
   * means a term moved -- the amount, the dates -- and carries a written
   * reason and an `award_amendments` row. This one means somebody wrote down
   * the subject matter of a grant already made. Keeping them apart means "what
   * changed about this grant's terms" stays an answerable query.
   */
  | 'award.described'
  | 'award.accepted'
  | 'payment.scheduled'
  | 'payment.recorded'
  // Its own action, not payment.recorded. "What did finance pay" is the
  // obvious audit query and it must not return cancellations.
  | 'payment.cancelled'
  // reporting
  | 'report_period.created'
  // Moving a deadline somebody outside this organization was told. Paired with
  // a report_period_amendments row, which 0029 makes mandatory.
  | 'report_period.due_date_moved'
  // generated in bulk from an award term, rather than created one at a time
  | 'report_period.generated'
  // Distinct from .generated on purpose. Generated means derived from an
  // award's term; this one means a human chose to ask, and chose the date.
  // Reading the log later, "who decided these were due in November" has an
  // answer only if the two are not the same word.
  | 'report_period.update_requested'
  // a grantee's in-progress report, autosaved. Recorded against the period.
  | 'report.draft_saved'
  | 'report.submitted'
  | 'report.accepted'
  | 'report.revisions_requested'
  | 'report.waived'
  // files and access
  | 'attachment.uploaded'
  | 'attachment.deleted'
  | 'attachment.download_url_issued'
  // Retention: the BYTES were destroyed. The attachment row survives with a
  // purged_at stamp, so this is not a delete -- it is the record of one.
  | 'attachment.purged'
  | 'attachment.retention_held'
  // the nightly D1 export
  | 'data.exported'
  /*
   * The full-text index, rebuilt from the applications table.
   *
   * Audited because it is the one operation that silently changes what staff
   * can FIND without changing a single application row. A cycle where search
   * suddenly returns different results needs a line saying who rebuilt it and
   * when, or the next person is debugging a ghost.
   */
  | 'search.reindexed'
  /*
   * A nonprofit asking to be connected to a grant it says it holds, and the
   * human answer to that. Audited because approving one hands over access to
   * another organization's grant history -- which is the single most
   * consequential thing anybody can do from the staff side without touching
   * money.
   */
  | 'grantee_claim.created'
  | 'grantee_claim.approved'
  | 'grantee_claim.rejected'
  | 'user.created'
  | 'user.deactivated'
  /*
   * Brought back. A deactivated account silently returning is exactly the
   * change somebody needs to be able to find afterwards, and 'user.created'
   * would be a lie about a row that already existed.
   */
  | 'user.reactivated'
  /*
   * The address an account signs in with was changed by staff. Its own action
   * rather than a generic 'user.updated': it ends sessions and moves who can
   * get in, which is the change somebody will come looking for.
   */
  | 'user.email_changed'
  | 'auth.magic_link_requested'
  | 'auth.logged_in'
  | 'auth.logged_out'
  | 'export.generated';

export type EntityType =
  | 'application'
  | 'application_answer'
  | 'organization'
  | 'contact'
  | 'user'
  | 'program'
  | 'program_stage'
  | 'cycle'
  | 'form_definition'
  | 'rubric'
  | 'rubric_criterion'
  | 'review_assignment'
  | 'review_score'
  | 'award'
  | 'payment'
  | 'metric_definition'
  | 'report_period'
  | 'report_submission'
  | 'attachment'
  | 'export'
  // The full-text index. Not a row anyone can open, which is the point: a
  // rebuild has to be attributable to somebody even though it touches no
  // record a person could name.
  | 'search_index'
  | 'grantee_claim';

export interface AuditInput {
  action: AuditAction;
  entityType: EntityType;
  entityId: string;
  /** State before the write. Omit for a create. */
  before?: Record<string, unknown> | null;
  /** State after the write. Omit for a delete. */
  after?: Record<string, unknown> | null;
}

/**
 * Columns that must never be copied into an audit before/after snapshot.
 *
 * The audit trail records that a value changed and who changed it. It is not a
 * second copy of every uploaded financial statement, and it is read by more
 * people than the record itself.
 */
const NEVER_SNAPSHOT = new Set([
  'submission_ip',
  'submission_user_agent',
  'password_hash',
  'token_hash',
]);

/**
 * Applied RECURSIVELY, not just at the top level.
 *
 * A nested submission_ip previously slipped through because filtering happened
 * only on the outermost object. audit_log is append-only with no supported
 * delete path, so anything that lands here lands permanently.
 */
function stripNeverSnapshot(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => stripNeverSnapshot(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (NEVER_SNAPSHOT.has(k)) continue;
    out[k] = stripNeverSnapshot(v, depth + 1);
  }
  return out;
}

function snapshot(value: Record<string, unknown> | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return JSON.stringify(redact(stripNeverSnapshot(value)));
}

/**
 * Which top-level fields differ between before and after.
 *
 * Precomputed at write time so "what changed on this award" is a column read
 * rather than a JSON diff across thousands of rows at report time.
 */
export function diffFields(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
): string[] {
  if (!before || !after) return [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changed: string[] = [];
  for (const k of keys) {
    if (NEVER_SNAPSHOT.has(k)) continue;
    if (JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) {
      changed.push(k);
    }
  }
  return changed.sort();
}

/**
 * An optional guard makes the audit INSERT conditional on the same predicate as
 * the mutation it accompanies. Without it, a batch whose mutations all no-op
 * (the losing side of a race) still writes an audit row claiming the change
 * happened -- an audit trail that records events that did not occur is worse
 * than none, because it is believed.
 */
export interface AuditGuard {
  sql: string;
  binds: unknown[];
}

function insertSql(guard?: AuditGuard): string {
  return `INSERT INTO audit_log (
   id, actor_user_id, actor_kind, actor_role, actor_organization_id,
   action, entity_type, entity_id,
   before_json, after_json, changed_fields_json,
   request_id, ip, user_agent, created_at
 ) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${guard ? guard.sql : '1=1'}`;
}

/**
 * Build the audit INSERT as a prepared statement, to be placed in the same
 * `db.batch()` as the mutation it describes. This is the normal path.
 */
export function auditStatement(
  db: D1Database,
  ctx: RequestContext,
  input: AuditInput,
  opts: {
    /** Make the audit row conditional on the same predicate as its mutation. */
    guard?: AuditGuard;
    /**
     * Explicit row id and timestamp. Only the seeder supplies these, so a
     * generated seed artifact is byte-stable and therefore reviewable as a
     * diff. Runtime callers omit them and get a random id and the wall clock.
     */
    id?: string;
    now?: string;
  } = {},
): D1PreparedStatement {
  const { guard, id, now } = opts;
  if (input.before == null && input.after == null) {
    // A mutating action must record at least one side. If both are absent, the
    // caller has misused the helper and we would be writing a contentless row.
    throw new Error(`audit ${input.action} must record a before or an after state`);
  }

  const actorKind = ctx.session ? 'user' : 'anonymous';
  return db.prepare(insertSql(guard)).bind(
    id ?? newId(),
    ctx.session?.userId ?? null,
    actorKind,
    ctx.session?.role ?? null,
    ctx.session?.organizationId ?? null,
    input.action,
    input.entityType,
    input.entityId,
    snapshot(input.before),
    snapshot(input.after),
    JSON.stringify(diffFields(input.before, input.after)),
    ctx.requestId,
    ctx.ip ?? null,
    ctx.userAgent ?? null,
    now ?? nowIso(),
    ...(guard?.binds ?? []),
  );
}

/**
 * Write an audit row on its own.
 *
 * Use ONLY where there is no accompanying database mutation to batch with —
 * a login, an export, a download URL being issued. Anywhere a row is being
 * written, use auditStatement() and one batch instead.
 *
 * This throws on failure rather than swallowing. A lost audit row is a
 * correctness failure, not a logging inconvenience.
 */
export async function writeAudit(
  db: D1Database,
  ctx: RequestContext,
  input: AuditInput,
): Promise<void> {
  await auditStatement(db, ctx, input).run();
}
