/**
 * Where each To do row sends staff. One place, import-free.
 *
 * WHY ITS OWN MODULE (2026-12). The links are the To do screen's whole
 * promise -- "press this and you are where the job is" -- and they are built
 * on the server but land in the browser. Staff screens sit behind Cloudflare
 * Access, so no browser test can drive the real Worker; the journey test
 * (scripts/e2e-journeys.mjs) runs on fixtures instead. Kept here, the
 * fixtures import the SAME links the server emits, so moving a screen or
 * renaming an anchor fails the journey rather than a person.
 *
 * Plain TypeScript with no imports, so Node can load it directly.
 */

export const TODO_LINKS = {
  claims: '/past-grantees',
  report: (reportPeriodId: string): string =>
    `/reporting?report=${encodeURIComponent(reportPeriodId)}`,
  retention: '/retention',
  emailGrantees: '/reporting#email-grantees',
  reportForm: (programId: string): string =>
    `/configuration#collect-reports-${encodeURIComponent(programId)}`,
  /** Straight to "Who can sign in", where a refused address is changed. */
  signIns: (organizationId: string): string =>
    `/organizations/${encodeURIComponent(organizationId)}#sign-ins`,
};
