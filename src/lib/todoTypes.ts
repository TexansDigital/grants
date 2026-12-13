/*
 * The To do item, in a module with no imports, so the web app can use the
 * server's own type instead of keeping a copy. The copy it used to keep went
 * out of date the first time a kind was added (2026-12).
 */

/**
 * How loudly an item asks.
 *
 * Three, not five. The point of the screen is a person glancing at it between
 * other work, and a scale finer than "now / soon / keep an eye on it" asks
 * them to rank things the software cannot rank for them.
 */
export type Urgency = 'now' | 'soon' | 'watch';

export interface TodoItem {
  /** Stable within a kind. Used as a React key and nothing else. */
  id: string;
  kind:
    | 'claim'
    | 'report_filed'
    | 'report_overdue'
    | 'report_due'
    | 'files_due'
    | 'emails_due'
    | 'report_form'
    | 'email_refused';
  /** Who this is about. An organization name, almost always. */
  title: string;
  /** One line saying what is being asked of the reader. */
  detail: string;
  /** Where to go. Null when the thing has no screen of its own yet. */
  href: string | null;
  /** ISO, for ordering within an urgency. Null sorts last. */
  dueAt: string | null;
  urgency: Urgency;
}
