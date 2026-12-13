import { describe, it, expect } from 'vitest';
import { db, ctxFor, adminSession, reviewerSession, applicantSession, appErrorFrom } from './helpers';
import { changeSignInEmail, signInAccounts } from '../src/lib/signInEmail';
import { issueLoginToken } from '../src/lib/tokens';
import { newId } from '../src/lib/ids';
import { nowIso } from '../src/lib/time';

/**
 * Changing the address a grantee signs in with.
 *
 * The change is a security event as much as a convenience: the old address may
 * belong to someone who has left the organization. So beyond "the address
 * changed", these pin that the old address stops working -- sessions ended,
 * outstanding links superseded -- and that the organization's contact row
 * follows, because the organization page joins contacts to accounts on email.
 */

let n = 0;

async function org(): Promise<string> {
  const id = newId();
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO organizations (id, legal_name, ein, status, created_at, updated_at)
       VALUES (?,?,?,'active',?,?)`,
    )
    .bind(id, `Invented Signin Trust ${++n}`, String(770000000 + n), now, now)
    .run();
  return id;
}

async function grantee(orgId: string, email = `old-${newId().slice(0, 8)}@example.org`) {
  const id = newId();
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO users (id, email, role, organization_id, is_active, created_at, updated_at)
       VALUES (?,?,'grantee',?,1,?,?)`,
    )
    .bind(id, email, orgId, now, now)
    .run();
  await db
    .prepare(
      `INSERT INTO contacts (id, organization_id, first_name, email, is_primary, created_at, updated_at)
       VALUES (?,?,?,?,1,?,?)`,
    )
    .bind(newId(), orgId, 'Invented', email, now, now)
    .run();
  return { id, email };
}

const fresh = () => `new-${newId().slice(0, 8)}@example.org`;

describe('changing a grantee sign-in email', () => {
  it('moves sign-in to the new address and ends everything the old one held', async () => {
    const orgId = await org();
    const u = await grantee(orgId);
    await issueLoginToken(db, ctxFor(null), { userId: u.id, email: u.email });
    const next = fresh();

    const out = await changeSignInEmail(db, ctxFor(adminSession()), {
      organizationId: orgId,
      userId: u.id,
      email: `  ${next.toUpperCase()} `,
    });
    expect(out.email).toBe(next);

    const row = await db
      .prepare(`SELECT email, sessions_valid_from FROM users WHERE id = ?`)
      .bind(u.id)
      .first<{ email: string; sessions_valid_from: string | null }>();
    expect(row!.email).toBe(next);
    expect(row!.sessions_valid_from).not.toBeNull();

    const live = await db
      .prepare(
        `SELECT COUNT(*) AS c FROM login_tokens
          WHERE user_id = ? AND consumed_at IS NULL AND superseded_at IS NULL`,
      )
      .bind(u.id)
      .first<{ c: number }>();
    expect(live!.c).toBe(0);

    const contacts = await db
      .prepare(`SELECT email FROM contacts WHERE organization_id = ? AND deleted_at IS NULL`)
      .bind(orgId)
      .all<{ email: string }>();
    expect(contacts.results.map((r) => r.email)).toEqual([next]);

    const audit = await db
      .prepare(`SELECT before_json, after_json FROM audit_log WHERE action = 'user.email_changed' AND entity_id = ?`)
      .bind(u.id)
      .all<{ before_json: string; after_json: string }>();
    expect(audit.results).toHaveLength(1);
    expect(JSON.parse(audit.results[0]!.before_json).email).toBe(u.email);
    expect(JSON.parse(audit.results[0]!.after_json).email).toBe(next);

    expect((await signInAccounts(db, orgId)).map((a) => a.email)).toEqual([next]);
  });

  it('still saves when the organization already has a contact at the new address', async () => {
    /*
     * contacts is unique on (organization, email). Without the NOT EXISTS
     * guard this batch aborts on the constraint and the admin gets a 500.
     */
    const orgId = await org();
    const u = await grantee(orgId);
    const next = fresh();
    const now = nowIso();
    await db
      .prepare(
        `INSERT INTO contacts (id, organization_id, first_name, email, created_at, updated_at)
         VALUES (?,?,?,?,?,?)`,
      )
      .bind(newId(), orgId, 'Already', next, now, now)
      .run();

    const out = await changeSignInEmail(db, ctxFor(adminSession()), {
      organizationId: orgId,
      userId: u.id,
      email: next,
    });
    expect(out.email).toBe(next);
  });

  it('refuses anyone who is not an administrator', async () => {
    const orgId = await org();
    const u = await grantee(orgId);
    for (const session of [reviewerSession(), applicantSession(orgId, u.id)]) {
      const err = await appErrorFrom(
        changeSignInEmail(db, ctxFor(session), { organizationId: orgId, userId: u.id, email: fresh() }),
      );
      expect(err.code).toBe('FORBIDDEN');
    }
    const row = await db.prepare(`SELECT email FROM users WHERE id = ?`).bind(u.id).first<{ email: string }>();
    expect(row!.email).toBe(u.email);
  });

  it('says not found when the account belongs to a different organization', async () => {
    const orgA = await org();
    const orgB = await org();
    const u = await grantee(orgB);
    const err = await appErrorFrom(
      changeSignInEmail(db, ctxFor(adminSession()), { organizationId: orgA, userId: u.id, email: fresh() }),
    );
    expect(err.code).toBe('NOT_FOUND');
    expect(err.publicMessage).toBe('That sign-in was not found on this organization.');
  });

  it('refuses an address another account already signs in with', async () => {
    const orgId = await org();
    const u = await grantee(orgId);
    const other = await grantee(await org());
    const err = await appErrorFrom(
      changeSignInEmail(db, ctxFor(adminSession()), { organizationId: orgId, userId: u.id, email: other.email }),
    );
    expect(err.code).toBe('CONFLICT');
    expect(err.publicMessage).toBe(
      'Another sign-in already uses that address. Each address can sign in to one account only.',
    );
  });

  it('refuses something that is not a full address, and the same address again', async () => {
    const orgId = await org();
    const u = await grantee(orgId);
    for (const email of ['', 'name@', 'name example.org', 42]) {
      const err = await appErrorFrom(
        changeSignInEmail(db, ctxFor(adminSession()), { organizationId: orgId, userId: u.id, email }),
      );
      expect(err.publicMessage).toBe('Enter a full email address, like name@example.org.');
    }
    const same = await appErrorFrom(
      changeSignInEmail(db, ctxFor(adminSession()), { organizationId: orgId, userId: u.id, email: u.email }),
    );
    expect(same.publicMessage).toBe('That is already the address they sign in with.');

    const audits = await db
      .prepare(`SELECT COUNT(*) AS c FROM audit_log WHERE action = 'user.email_changed' AND entity_id = ?`)
      .bind(u.id)
      .first<{ c: number }>();
    expect(audits!.c).toBe(0);
  });
});
