/**
 * Where a Data health row opens (2026-12).
 *
 * Import-free apart from a type, so the staff bundle and the tests share it.
 * An exhaustive switch: adding a HealthKind without deciding where it opens
 * is a type error, which is the guard against the bug this replaced --
 * organization rows opened an applications list that was empty for every
 * past grantee, and award and report rows printed a short id although both
 * have pages.
 */
import { TODO_LINKS } from './todoLinks';

/** What a row points at. The UI turns this into a link where a screen exists. */
export type HealthKind =
  | 'award'
  | 'organization'
  | 'application'
  | 'report_period'
  | 'attachment'
  /*
   * Something the system recorded about itself, pointing at no record. Its id
   * is an error code rather than a row id, so the UI must not offer to open it
   * or print a truncated id in place of a link.
   */
  | 'system';

export function healthHref(kind: HealthKind, id: string): string | null {
  switch (kind) {
    case 'application':
      return `/applications/${encodeURIComponent(id)}`;
    case 'organization':
      return `/organizations/${encodeURIComponent(id)}`;
    case 'award':
      return `/awards/${encodeURIComponent(id)}`;
    case 'report_period':
      return TODO_LINKS.report(id);
    // An unclaimed upload has no page: the id is what to look up in R2.
    case 'attachment':
      return null;
    // An error code, not a record.
    case 'system':
      return null;
    default: {
      const never: never = kind;
      return never;
    }
  }
}
