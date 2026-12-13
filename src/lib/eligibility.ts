/**
 * The eligibility screen: the only route that creates an applicant.
 *
 * Everything before this point serves accounts that already exist. This is
 * where a nonprofit that has never applied becomes an organization, a contact
 * and a user -- and where an ineligible one is told so before writing a word
 * of narrative.
 *
 * ORDER MATTERS AND IS DELIBERATE:
 *
 *   1. Turnstile and rate limits, before anything is read or written.
 *   2. The cycle must actually be open. A closed cycle is checked against the
 *      SERVER clock and the stored timestamps, never against anything the
 *      browser sent.
 *   3. The whole form is validated server-side. The client validates the same
 *      definition, but a client is a convenience and not a gate.
 *   4. Identity is resolved, which may refuse.
 *   5. The application row and its answers are written in ONE batch.
 *   6. A sign-in link goes out.
 *
 * Steps 4 and 5 are separate batches because identity resolution is idempotent
 * -- if the process dies between them the applicant resubmits and lands on the
 * same organization, contact and user rather than a duplicate set.
 */

import type { Env, RequestContext } from '../types';

/** Where an applicant is told to write when the software cannot help them. */
const SUPPORT_EMAIL = 'grants@houstontexansfoundation.org';
import { AppError, validationFailed } from './errors';
import { newId } from './ids';
import { nowIso, formatInZone } from './time';
import { auditStatement, writeAudit } from './audit';
import { allFields, validateSubmission } from './forms';
import { loadFormDefinition } from './loadForm';
import { promote } from './mapsTo';
import { answerStatements } from './submit';
import { resolveApplicantIdentity } from './identity';
import { issueLoginToken, TOKEN_TTL_MS } from './tokens';
import { sendEmailQuietly, transportFor } from './email';
import { SIGN_IN_LINK, SIGN_IN_PROBLEM } from './emailTemplates';
import { checkRateLimit, SIGN_IN_EMAIL_LIMIT, SIGN_IN_IP_LIMIT } from './rateLimit';
import { verifyTurnstile } from './turnstile';
import { checkCompliance } from './compliance';

interface CycleRow {
  id: string;
  program_id: string;
  status: string;
  opens_at: string;
  closes_at: string;
}

export interface EligibilityBody {
  cycleId?: unknown;
  answers?: unknown;
  turnstileToken?: unknown;
}

export async function submitEligibility(
  request: Request,
  env: Env,
  ctx: RequestContext,
  opts: { fetcher?: typeof fetch; now?: Date } = {},
): Promise<Response> {
  const now = opts.now ?? new Date();
  const body = (await request.json().catch(() => ({}))) as EligibilityBody;

  const turnstile = await verifyTurnstile(
    env,
    typeof body.turnstileToken === 'string' ? body.turnstileToken : null,
    ctx.ip,
    opts.fetcher,
  );
  if (!turnstile.ok) {
    throw new AppError('FORBIDDEN', 'We could not verify that you are a person. Please try again.', {
      internalMessage: `turnstile ${turnstile.reason}`,
      severity: 'warn',
    });
  }

  const byIp = await checkRateLimit(env, SIGN_IN_IP_LIMIT, ctx.ip ?? 'unknown');
  if (!byIp.allowed) {
    throw new AppError('RATE_LIMITED', 'Too many attempts. Please wait a few minutes.', {
      internalMessage: 'eligibility ip rate limit',
      severity: 'warn',
    });
  }

  const cycleId = typeof body.cycleId === 'string' ? body.cycleId : '';
  const answers = isRecord(body.answers) ? body.answers : {};

  const cycle = await env.DB.prepare(
    `SELECT c.id, c.program_id, c.status, c.opens_at, c.closes_at,
            p.name AS program_name
       FROM cycles c JOIN programs p ON p.id = c.program_id
      WHERE c.id = ? AND c.deleted_at IS NULL`,
  )
    .bind(cycleId)
    .first<CycleRow & { program_name: string }>();

  // 404 rather than 400 for a cycle that is not open: an unauthenticated
  // caller learns nothing about which cycles exist in what state.
  if (!cycle || !isAcceptingApplications(cycle, now)) {
    throw new AppError('NOT_FOUND', 'That application is not open.', {
      internalMessage: cycle ? `cycle ${cycleId} not open (${cycle.status})` : `no cycle ${cycleId}`,
      severity: 'warn',
    });
  }

  // The FIRST stage of the program, by sort order, and only a PUBLISHED form.
  // Serving a draft definition to the public would let an unfinished form
  // collect real answers.
  const form = await env.DB.prepare(
    `SELECT fd.id, fd.stage_id
       FROM form_definitions fd
       JOIN program_stages ps ON ps.id = fd.stage_id
      WHERE fd.program_id = ? AND fd.status = 'published' AND fd.deleted_at IS NULL
        AND ps.deleted_at IS NULL AND ps.gate_on_prior_decision = 0
      ORDER BY ps.sort_order
      LIMIT 1`,
  )
    .bind(cycle.program_id)
    .first<{ id: string; stage_id: string }>();

  if (!form) {
    throw new AppError('NOT_FOUND', 'That application is not open.', {
      internalMessage: `no published ungated stage for program ${cycle.program_id}`,
      severity: 'error',
    });
  }

  /*
   * IS THIS THE ONLY STAGE?
   *
   * CLAUDE.md lists three program shapes, and "Single application" is one of
   * them. For the two-stage shape the form above is a short eligibility gate,
   * and marking it submitted is right: passing it IS the decision.
   *
   * For a single-stage program the same code was marking the FULL application
   * submitted -- from a screen with its uploads disabled, because no
   * application row exists yet to attach them to, and with required-ness
   * relaxed for the same reason. A nonprofit would answer thirty-four
   * questions, press submit, and have an application on file with none of its
   * three required documents and no way back to add them.
   *
   * A later stage counts only if it has a PUBLISHED form. A stage configured
   * but not built is not a step anybody can take.
   */
  const laterStage = await env.DB.prepare(
    `SELECT 1 AS present
       FROM program_stages later
       JOIN form_definitions fd
         ON fd.stage_id = later.id AND fd.status = 'published' AND fd.deleted_at IS NULL
      WHERE later.program_id = ?
        AND later.deleted_at IS NULL
        AND later.sort_order > (SELECT sort_order FROM program_stages WHERE id = ?)
      LIMIT 1`,
  )
    .bind(cycle.program_id, form.stage_id)
    .first<{ present: number }>();
  const isOnlyStage = !laterStage;

  const definition = await loadFormDefinition(env.DB, form.id);
  const outcome = validateSubmission(definition, answers);
  if (outcome.errors.length > 0) throw validationFailed(outcome.errors);

  const fields = allFields(definition);
  const promoted = promote(fields, outcome.answers);

  const email = String(promoted.application.primary_contact_email ?? '').trim().toLowerCase();
  const ein = String(promoted.organization.ein ?? '');
  const legalName = String(promoted.organization.legal_name ?? '').trim();
  if (!email || !ein || !legalName) {
    // Only reachable if a program published an eligibility form without the
    // promotion targets, which the coverage gate refuses. Fail loudly rather
    // than creating a nameless organization.
    throw new AppError('VALIDATION_FAILED', 'This form is not configured correctly.', {
      internalMessage: `eligibility form ${form.id} did not promote name, ein and email`,
      severity: 'error',
    });
  }

  const byEmail = await checkRateLimit(env, SIGN_IN_EMAIL_LIMIT, email);
  if (!byEmail.allowed) {
    throw new AppError('RATE_LIMITED', 'Too many attempts. Please wait a few minutes.', {
      internalMessage: 'eligibility email rate limit',
      severity: 'warn',
    });
  }

  const identity = await resolveApplicantIdentity(env.DB, ctx, {
    ein,
    legalName,
    email,
    firstName: String(promoted.contact.first_name ?? ''),
    lastName: String(promoted.contact.last_name ?? ''),
  });

  if (identity.kind !== 'ready') {
    /*
     * ONE ANSWER FOR EVERY OUTCOME, and the reason goes to the mailbox.
     *
     * This endpoint is public and unauthenticated. Answering differently per
     * outcome made it an oracle: type a Foundation address and the 409 told
     * you it was staff; type a nonprofit's EIN and the response told you
     * whether that nonprofit had applied this cycle. src/lib/auth.ts already
     * goes out of its way to return an identical 404 for three different
     * account states for exactly this reason, and this endpoint was quietly
     * undoing that.
     *
     * `invalid_ein` is the one exception and is not a leak: it is about the
     * digits the caller just typed, it blocks them from proceeding at all, and
     * saying nothing would leave a legitimate applicant staring at a screen
     * that appears to have worked.
     */
    if (identity.kind === 'invalid_ein') return identityProblem('invalid_ein');

    const reason =
      identity.kind === 'email_belongs_to_staff'
        ? 'staff_account'
        : identity.kind === 'email_belongs_to_other_organization'
          ? 'other_organization'
          : 'ambiguous_organization';

    await sendEmailQuietly(
      'ELIGIBILITY_EMAIL_NOT_SENT',
      env,
      ctx,
      {
        template: SIGN_IN_PROBLEM,
        to: email,
        // Keyed on the address and the reason, so somebody retrying the same
        // mistake three times gets one explanation rather than three.
        idempotencyKey: `sign_in_problem:${reason}:${email}`,
        vars: {
          reason,
          supportEmail: SUPPORT_EMAIL,
          // The program's own name. It said "Inspire Change" for every
          // program -- nothing about the first program is meant to be
          // hard-coded (CLAUDE.md), and the second one would have been told
          // it was applying to the first.
          destination: `${cycle.program_name} application`,
        },
        context: { reason },
      },
      transportFor(env),
    );

    await writeAudit(env.DB, ctx, {
      action: 'auth.magic_link_requested',
      entityType: 'user',
      entityId: email,
      after: { outcome: identity.kind, sent: 'sign_in_problem' },
    });

    return accepted(email, 'new');
  }

  // --- has this organization already passed eligibility for this cycle? -----
  //
  // Submitting twice is an ORDINARY thing to do: the email did not arrive, or
  // arrived late, or went to a colleague. The per-cycle application limit is a
  // database constraint, so without this the second attempt was a 500 -- an
  // internal error shown to somebody doing something entirely reasonable.
  //
  // The right answer is to be idempotent: keep the application they already
  // have, and send another link.
  const already = await env.DB.prepare(
    `SELECT a.id FROM applications a
       JOIN form_definitions fd ON fd.id = a.form_definition_id
      WHERE a.cycle_id = ? AND a.organization_id = ? AND fd.id = ?
        AND a.deleted_at IS NULL
      LIMIT 1`,
  )
    .bind(cycle.id, identity.organizationId, form.id)
    .first<{ id: string }>();

  if (already) {
    await sendSignInLink(env, ctx, {
      userId: identity.userId,
      email,
      applicationId: already.id,
      stamp: nowIso(),
      destination: `${cycle.program_name} application`,
    });
    // 'new', not 'again'. Saying "you have already completed this step" to an
    // unauthenticated caller answers "has this nonprofit applied?" for anyone
    // holding a public EIN. The applicant gets a working link either way, and
    // the email itself can tell them which application it opens.
    return accepted(email, 'new');
  }

  /*
   * --- the program's compliance policy -------------------------------------
   *
   * Checked HERE, after the already-applied short-circuit, on purpose. The gate
   * is on STARTING an application, not on continuing one: an organization that
   * got in before the policy bit, or before a report went late, keeps the link
   * to the application they already have.
   *
   * And it answers like every other refusal on this endpoint -- the same
   * `accepted` shape to the caller, the reason to the mailbox. Saying "you have
   * an overdue report" inline would turn a public, unauthenticated endpoint
   * into an oracle on which nonprofits are delinquent with the Foundation, for
   * anyone holding an EIN off a Form 990.
   */
  const compliance = await checkCompliance(env.DB, cycle.program_id, identity.organizationId);
  if (compliance.decision === 'block') {
    await sendEmailQuietly(
      'ELIGIBILITY_EMAIL_NOT_SENT',
      env,
      ctx,
      {
        template: SIGN_IN_PROBLEM,
        to: email,
        idempotencyKey: `sign_in_problem:reports_outstanding:${email}`,
        vars: {
          reason: 'reports_outstanding',
          supportEmail: SUPPORT_EMAIL,
          destination: 'grant application',
        },
        context: { reason: 'reports_outstanding' },
      },
      transportFor(env),
    );

    await writeAudit(env.DB, ctx, {
      action: 'application.blocked_by_compliance',
      entityType: 'organization',
      entityId: identity.organizationId,
      after: {
        cycle_id: cycle.id,
        program_id: cycle.program_id,
        policy: compliance.policy,
        // Ids, not the message. The reports are rows anyone can go and read.
        overdue_report_period_ids: compliance.overdue.map((r) => r.reportPeriodId),
      },
    });

    return accepted(email, 'new');
  }

  // --- the application row, its answers, and the audit, in one batch --------
  const applicationId = newId();
  const stamp = nowIso();
  // The version of the guidelines this applicant attested to, pinned on the
  // row rather than looked up later -- the document moves and the attestation
  // does not.
  const guidelinesVersion = (
    await env.DB.prepare(`SELECT guidelines_version FROM programs WHERE id = ?`)
      .bind(cycle.program_id)
      .first<{ guidelines_version: string | null }>()
  )?.guidelines_version ?? null;
  const statements = [
    env.DB.prepare(
      `INSERT INTO applications (id, cycle_id, stage_id, organization_id, form_definition_id,
         submitted_by_contact_id, status, created_at, updated_at)
       SELECT ?, ?, fd.stage_id, ?, fd.id, ?, 'draft', ?, ?
         FROM form_definitions fd WHERE fd.id = ?`,
    ).bind(applicationId, cycle.id, identity.organizationId, identity.contactId, stamp, stamp, form.id),

    // Written while the row is still 'draft', because answerStatements guards
    // on that -- the same guard the autosave path relies on. The flip to
    // 'submitted' is the last statement in the batch.
    ...answerStatements(env.DB, applicationId, definition, outcome.answers, stamp),

    // Promotion is the whole point of maps_to: without it the answers exist
    // only in application_answers, and every cross-program report has to parse
    // that table forever. The first version of this route flipped the status
    // and wrote no promoted column at all.
    /*
     * THE STATUS FLIP IS CONDITIONAL. On a single-stage program this leaves
     * the row a DRAFT carrying every answer they gave, and the link below
     * takes them into the real form to attach their documents and submit it
     * properly. Nothing they typed is lost -- answerStatements has already
     * written it -- so the form opens prefilled.
     *
     * submitted_at, the IP and the user agent are the record of somebody
     * pressing submit. Stamping them on a draft would put a submission on
     * file that never happened.
     */
    env.DB.prepare(
      `UPDATE applications
          SET status = ${isOnlyStage ? "'draft'" : "'submitted'"},
              submitted_at = ${isOnlyStage ? 'NULL' : '?'},
              updated_at = ?,
              submission_ip = ${isOnlyStage ? 'NULL' : '?'},
              submission_user_agent = ${isOnlyStage ? 'NULL' : '?'},
              requested_amount_cents = ?,
              organization_name_at_submit = ?,
              ein_at_submit = ?,
              primary_contact_email = ?,
              counties_served_json = ?,
              guidelines_version = ?
        WHERE id = ? AND status = 'draft'`,
    ).bind(
      ...(isOnlyStage ? [stamp] : [stamp, stamp, ctx.ip, ctx.userAgent]),
      promoted.application.requested_amount_cents ?? null,
      promoted.application.organization_name_at_submit ?? legalName,
      promoted.application.ein_at_submit ?? ein,
      promoted.application.primary_contact_email ?? email,
      promoted.application.counties_served_json ?? null,
      guidelinesVersion,
      applicationId,
    ),

    auditStatement(env.DB, ctx, {
      // A draft that was started is not an application that was submitted, and
      // an audit trail that says otherwise is the one place this must not be
      // approximated.
      action: isOnlyStage ? 'application.created' : 'application.submitted',
      entityType: 'application',
      entityId: applicationId,
      after: {
        cycle_id: cycle.id,
        organization_id: identity.organizationId,
        stage: isOnlyStage ? 'application' : 'eligibility',
        status: isOnlyStage ? 'draft' : 'submitted',
        source: 'public_entry',
      },
    }),
  ];
  await env.DB.batch(statements);

  // --- and the link --------------------------------------------------------
  await sendSignInLink(env, ctx, {
    userId: identity.userId, email, applicationId, stamp,
    destination: `${cycle.program_name} application`,
  });
  return accepted(email, isOnlyStage ? 'continue' : 'new');
}

async function sendSignInLink(
  env: Env,
  ctx: RequestContext,
  o: { userId: string; email: string; applicationId: string; stamp: string; destination: string },
): Promise<void> {
  const issued = await issueLoginToken(env.DB, ctx, { userId: o.userId, email: o.email });
  const base = (env.APPLICANT_BASE_URL ?? '').replace(/\/+$/, '');
  await sendEmailQuietly(
    'ELIGIBILITY_EMAIL_NOT_SENT',
    env,
    ctx,
    {
      template: SIGN_IN_LINK,
      to: o.email,
      idempotencyKey: `sign_in_link:${issued.tokenId}`,
      vars: {
        url: `${base}/auth/verify?token=${encodeURIComponent(issued.token)}`,
        expiresInMinutes: Math.round(TOKEN_TTL_MS / 60000),
        destination: o.destination,
        requestedAtDisplay: formatInZone(o.stamp, env.DISPLAY_TIMEZONE),
        requestAnotherUrl: `${base}/sign-in`,
      },
      context: { user_id: o.userId, application_id: o.applicationId },
    },
    transportFor(env),
  );
}

function accepted(email: string, kind: 'new' | 'again' | 'continue'): Response {
  return new Response(
    JSON.stringify({
      // The applicant just typed this address, so saying we sent it there
      // reveals nothing they do not already know -- unlike the
      // request-a-link endpoint, where the address is a guess.
      /*
       * 'continue' is the single-stage wording. Saying "you are eligible to
       * apply" to somebody whose application is a DRAFT they still have to
       * finish is the sentence that makes them stop -- and the documents are
       * exactly what is left.
       */
      message:
        kind === 'again'
          ? 'You have already completed this step. We have sent a fresh sign-in link to your email address; it expires in 15 minutes.'
          : kind === 'continue'
            ? 'Your answers are saved. We have sent a sign-in link to your email address so you ' +
              'can attach your documents and submit; it expires in 15 minutes.'
            : 'You are eligible to apply. We have sent a sign-in link to your email address; it expires in 15 minutes.',
      email,
    }),
    { status: 201, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } },
  );
}

/**
 * A cycle accepts applications only when its status says so AND the clock
 * agrees. Both, because a status left on 'open' past its close date is the
 * likelier operational mistake and the one an applicant would exploit by
 * accident rather than on purpose.
 */
export function isAcceptingApplications(
  cycle: Pick<CycleRow, 'status' | 'opens_at' | 'closes_at'>,
  now: Date,
): boolean {
  if (cycle.status !== 'open') return false;
  const opens = Date.parse(cycle.opens_at);
  const closes = Date.parse(cycle.closes_at);
  if (Number.isNaN(opens) || Number.isNaN(closes)) return false;
  const t = now.getTime();
  return t >= opens && t < closes;
}

function identityProblem(kind: string): Response {
  // Each of these is a human-shaped problem, so each gets a human-shaped
  // sentence and a way forward. None of them says anything about another
  // organization beyond what the applicant already typed.
  const messages: Record<string, string> = {
    ambiguous_organization:
      'We have more than one record for that EIN and cannot tell which is yours. Please email grants@houstontexansfoundation.org and we will sort it out.',
    email_belongs_to_other_organization:
      'That email address is already registered to a different organization. Please use an address for this organization, or email grants@houstontexansfoundation.org.',
    email_belongs_to_staff:
      'That email address cannot be used to apply. Please use an address belonging to your organization.',
    invalid_ein: 'That EIN does not look right. It should be nine digits, for example 76-1234567.',
  };
  return new Response(
    JSON.stringify({
      error: { code: 'IDENTITY_CONFLICT', message: messages[kind] ?? messages.invalid_ein },
    }),
    { status: 409, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } },
  );
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
