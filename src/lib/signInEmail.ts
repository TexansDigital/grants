/**
 * Change the address a grantee or applicant signs in with.
 *
 * WHY THIS EXISTS (2026-12 usability review). When a grantee's mail server
 * refused us, or a grantee wrote in from a new address, the only fix was to
 * send it to the one person who could edit the database. That made Adam the
 * help desk for every bounced email in a 13-grantee round, and it is the
 * clearest case of the team having nowhere to go in the app to do their job.
 *
 * WHAT A CHANGE DOES, all in one batch so it lands whole or not at all:
 *
 *   1. users.email becomes the new address. Sign-in is keyed on the address,
 *      so from this moment only the new one gets a link.
 *   2. Every session the account holds is ended (`sessions_valid_from`). The
 *      old address may belong to somebody who has left the organization; a
 *      browser still signed in as them must not keep working.
 *   3. Sign-in links already sent to the old address are superseded, for the
 *      same reason. Marked, never deleted.
 *   4. The organization's contact rows carrying the old address follow it,
 *      because the organization page joins contacts to accounts ON EMAIL --
 *      leaving them would make the person look like they lost their login.
 *   5. One audit row, before and after.
 *
 * NOTHING IS EMAILED. Telling the grantee is a human decision -- a phone call
 * may be the reason the address is known to be wrong -- and the next report
 * email or sign-in request goes to the new address on its own.
 *
 * ADMIN ONLY, and the account must belong to the organization named in the
 * URL. An admin can see every organization, so this is not an access-control
 * boundary; it is what stops a stale page changing the wrong person.
 */

import type { RequestContext } from '../types';
import { AppError } from './errors';
import { auditStatement } from './audit';
import { nowIso } from './time';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export interface SignInAccount {
  userId: string;
  email: string;
  role: string;
  lastLoginAt: string | null;
}

export async function changeSignInEmail(
  db: D1Database,
  ctx: RequestContext,
  input: { organizationId: string; userId: string; email: unknown },
): Promise<SignInAccount> {
  if (ctx.session?.role !== 'admin') {
    throw new AppError('FORBIDDEN', 'Only an administrator can do that.', {
      internalMessage: `sign-in email change attempted by role ${ctx.session?.role ?? 'none'}`,
      severity: 'warn',
    });
  }

  const raw = typeof input.email === 'string' ? input.email : '';
  /*
   * Lower-cased because users.email carries CHECK (email = lower(email)) and
   * the sign-in form lower-cases what people type. Stored any other way, the
   * grantee would type their address and get "no link" for ever.
   */
  const email = raw.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    throw new AppError('VALIDATION_FAILED', 'Enter a full email address, like name@example.org.');
  }

  const user = await db
    .prepare(
      `SELECT id, email, role, last_login_at AS lastLoginAt FROM users
        WHERE id = ? AND organization_id = ? AND deleted_at IS NULL AND is_active = 1
          AND role IN ('grantee','applicant')`,
    )
    .bind(input.userId, input.organizationId)
    .first<{ id: string; email: string; role: string; lastLoginAt: string | null }>();
  if (!user) {
    throw new AppError('NOT_FOUND', 'That sign-in was not found on this organization.');
  }
  if (user.email === email) {
    throw new AppError('VALIDATION_FAILED', 'That is already the address they sign in with.');
  }

  const taken = await db
    .prepare(`SELECT id FROM users WHERE email = ? AND deleted_at IS NULL`)
    .bind(email)
    .first<{ id: string }>();
  if (taken) {
    /*
     * Said plainly to the admin -- this is an admin-only screen, and "it did
     * not work" would leave them guessing. Two accounts cannot share an
     * address: a sign-in link would not know which of them it was for.
     */
    throw new AppError(
      'CONFLICT',
      'Another sign-in already uses that address. Each address can sign in to one account only.',
    );
  }

  const now = nowIso();
  await db.batch([
    db
      .prepare(
        `UPDATE users SET email = ?, sessions_valid_from = ?, updated_at = ?
          WHERE id = ? AND email = ?`,
      )
      .bind(email, now, now, user.id, user.email),
    db
      .prepare(
        `UPDATE login_tokens SET superseded_at = ?
          WHERE user_id = ? AND consumed_at IS NULL AND superseded_at IS NULL
            AND expires_at > ?`,
      )
      .bind(now, user.id, now),
    db
      .prepare(
        /*
         * Skipped when the organization already has a contact at the new
         * address: contacts are unique per (organization, email), so moving
         * the old row onto it would abort the whole batch. The person is then
         * already listed under the new address, which is the outcome wanted;
         * the old contact row stays as it was rather than being deleted.
         */
        `UPDATE contacts SET email = ?, updated_at = ?
          WHERE organization_id = ? AND email = ? AND deleted_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM contacts c2
               WHERE c2.organization_id = ? AND c2.email = ? AND c2.deleted_at IS NULL)`,
      )
      .bind(email, now, input.organizationId, user.email, input.organizationId, email),
    auditStatement(db, ctx, {
      action: 'user.email_changed',
      entityType: 'user',
      entityId: user.id,
      before: { email: user.email, organization_id: input.organizationId },
      after: { email, organization_id: input.organizationId, sessions_ended_at: now },
    }),
  ]);

  return { userId: user.id, email, role: user.role, lastLoginAt: user.lastLoginAt };
}

/** The accounts that can sign in for an organization, for its page. */
export async function signInAccounts(
  db: D1Database,
  organizationId: string,
): Promise<SignInAccount[]> {
  const { results } = await db
    .prepare(
      `SELECT id AS userId, email, role, last_login_at AS lastLoginAt FROM users
        WHERE organization_id = ? AND deleted_at IS NULL AND is_active = 1
          AND role IN ('grantee','applicant')
        ORDER BY email`,
    )
    .bind(organizationId)
    .all<SignInAccount>();
  return results ?? [];
}
