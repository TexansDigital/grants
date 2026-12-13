/**
 * Shared types for the Steward Worker.
 */

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  /**
   * Where the nightly D1 export goes. A SEPARATE bucket from FILES on purpose:
   * one export contains every organization's data, and concentrating that
   * beside applicant uploads means one bucket-level mistake exposes both.
   */
  BACKUPS?: R2Bucket;
  SESSIONS: KVNamespace;
  ENVIRONMENT: string;
  DISPLAY_TIMEZONE: string;
  /**
   * Cloudflare Access team domain and application audience tag.
   *
   * Empty means staff authentication is unconfigured, and every staff route
   * fails closed. Neither value is a secret: the team domain is a public
   * hostname and the audience tag is an application identifier.
   */
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  /**
   * Outbound email.
   *
   * RESEND_API_KEY is a Wrangler secret and is absent everywhere it has not
   * been deliberately set. That absence is the safety property: with no key,
   * lib/email.ts records every send as 'suppressed' and calls nothing, so a
   * preview run or a test cannot mail a real applicant.
   *
   * EMAIL_FROM and EMAIL_REPLY_TO are public addresses, not secrets, and live
   * in wrangler.toml. From must be on a domain with SPF, DKIM and DMARC
   * published, or mail will be filed as spam no matter what this code does.
   */
  RESEND_API_KEY?: string;
  /**
   * Turnstile. A secret, so absent unless deliberately set.
   *
   * lib/turnstile.ts fails CLOSED on production when this is missing and skips
   * elsewhere, so forgetting it cannot silently ship a public form with no bot
   * protection, and a preview run still works without a Cloudflare account.
   */
  TURNSTILE_SECRET_KEY?: string;
  /**
   * "1" means this environment is NOT public, so a missing Turnstile secret
   * may be skipped instead of failing closed.
   *
   * A var, not a secret, and deliberately so: it must be reviewable in a diff.
   * checkConfig refuses to find it in the default or production var blocks,
   * because those are what serve apply.<domain> to real nonprofits.
   */
  TURNSTILE_OPTIONAL?: string;
  /**
   * The Turnstile SITE key, which is public by design.
   *
   * A plain var rather than a secret, and handed to the browser in the public
   * cycles response: the widget cannot render without it, and it is printed in
   * the HTML of every site that uses Turnstile. Treating it as a secret would
   * be theatre that breaks the form.
   */
  TURNSTILE_SITE_KEY?: string;
  /**
   * R2 signing, for presigned uploads. The key and secret are Wrangler
   * secrets; the bucket and account id are not credentials and live in
   * wrangler.toml. Absent them, uploads refuse rather than half-work.
   */
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_BUCKET_NAME?: string;
  R2_ACCOUNT_ID?: string;
  /**
   * Origin applicants reach, e.g. https://apply.houstontexansfoundation.org.
   *
   * Used to build sign-in links. NOT derived from the incoming request: a
   * Host header is attacker-controlled, and a magic link built from one would
   * send the applicant somewhere of the attacker's choosing carrying a live
   * token. Configured, not inferred.
   */
  APPLICANT_BASE_URL?: string;
  /**
   * Origin staff reach, e.g. https://grants.houstontexansfoundation.org.
   *
   * Configured for the same reason APPLICANT_BASE_URL is: a link in an email
   * cannot be built from a Host header. Only used for links INTO the app in
   * notices sent to staff, which is why it is optional -- an environment with
   * no staff hostname sends notices carrying no link rather than failing.
   */
  STAFF_BASE_URL?: string;
  /**
   * How many days after a decision an applicant's uploaded financial
   * documents are destroyed. Read as an integer; anything unparseable or
   * below one falls back to the built-in default rather than being obeyed --
   * a typo here would otherwise destroy documents on the day of the decision.
   */
  RETENTION_DAYS?: string;
  /** Days after a report is ACCEPTED before its documents are purged. Unset means never. */
  REPORT_RETENTION_DAYS?: string;
  /**
   * Whether the NIGHTLY CRON may mail grantees on its own. `"on"` and nothing
   * else. Unset means it may not.
   *
   * OFF BY DEFAULT, AND DELIBERATELY FAIL-SAFE. Until 2026-10-09 there was no
   * switch at all: `wrangler.toml` sets `crons = ["0 7 * * *"]`, the scheduled
   * handler called `runReportReminders` unconditionally, and the awards
   * importer had already created an active grantee login from every row of the
   * 2025 spreadsheet. So setting a due date was enough to mail thirteen
   * nonprofits at 2am Central, fourteen days out, with nobody having read the
   * letter. `docs/ONBOARDING.md` stated the opposite until that morning, and
   * `docs/BLOCKED-ON-YOU.md` §3.10 then told the Foundation to turn the chase
   * off -- an instruction with no mechanism behind it.
   *
   * The default is off rather than on because the failure modes are not
   * symmetrical. Off when it should be on means a reminder is late and a human
   * notices. On when it should be off means mail that cannot be recalled
   * reaches organizations the Foundation funds.
   *
   * THIS DOES NOT TOUCH THE MANUAL PATH. `runRemindersNow` -- the Reports
   * screen's "Send N now", which lists every address and refuses if the count
   * moved -- ignores this entirely. That is the point: the switch removes the
   * unattended send, not the ability to send.
   */
  REMINDERS_AUTOMATIC?: string;
  /**
   * An outside monitor's ping URL, hit once at the end of a nightly run in
   * which every job succeeded. Optional. A capability URL -- anyone holding it
   * can fake a healthy night -- so it is set as a SECRET, not a var:
   *   npx wrangler secret put HEARTBEAT_URL --env production
   */
  HEARTBEAT_URL?: string;
  EMAIL_FROM?: string;
  EMAIL_REPLY_TO?: string;
  /**
   * The built single-page app (wrangler `[assets]`).
   *
   * Optional so the Worker and its tests run with no build output present. When
   * it is missing, the API is unaffected and the app routes 404 rather than
   * failing in a way that looks like an outage.
   */
  ASSETS?: Fetcher;
}

export type Role = 'admin' | 'reviewer' | 'applicant' | 'grantee' | 'executive';

/**
 * The authenticated session.
 *
 * `organizationId` is the ONLY source of organization scoping in the system.
 * It is derived from the session at authentication time and is never read from
 * a request parameter, body, or header. See lib/scope.ts.
 */
export interface Session {
  userId: string;
  email: string;
  role: Role;
  /** Always set for applicant/grantee, always null for admin/reviewer/executive. */
  organizationId: string | null;
}

/** Request-scoped context threaded through handlers for audit and error logging. */
export interface RequestContext {
  requestId: string;
  session: Session | null;
  ip: string | null;
  userAgent: string | null;
  route: string | null;
  method: string | null;
}
