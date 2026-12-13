/**
 * The top of every staff page, and the three kinds of note (2026-12).
 *
 * WHY THIS EXISTS. Every staff page opened the same way: a white card, a
 * 20px heading, a grey paragraph in a blue-edged box. To do, a grant, an
 * organization and the report desk were indistinguishable at a glance, and a
 * box that said "nothing to do here" looked exactly like one that said
 * "nobody at this nonprofit can be reached". Adam's words were "all of these
 * pages look exactly the same".
 *
 * So a page now says, in this order and in the same place every time:
 *
 *   - where you are     (the eyebrow: the section, or a crumb back up to it)
 *   - what this is      (a title one size larger than any panel heading)
 *   - what it is for    (one sentence, never more)
 *   - how it stands     (a status line: counts and the badge)
 *   - what to do next   (at most ONE primary button, top right)
 *
 * And a note says by its colour which of three things it is:
 *
 *   - info     grey.  Background a reader may skip. Long reasons fold behind
 *                     "Why?" so the sentence that matters is not buried.
 *   - action   amber. Somebody here has to do something. Carries its button.
 *   - problem  red.   Something is wrong and the page cannot fix it alone.
 *
 * Red stays rare on purpose: CLAUDE.md reserves Battle Red for the
 * highest-priority alerts, and a page that is red everywhere has no alerts.
 */

import type { ReactElement, ReactNode } from 'react';

export interface Crumb {
  label: string;
  onClick: () => void;
}

export function PageHeader({
  eyebrow,
  crumb,
  title,
  badge,
  purpose,
  status,
  action,
}: {
  /** The section this page belongs to. Ignored when `crumb` is given. */
  eyebrow?: string;
  /** A way back up, for a page that is one record inside a section. */
  crumb?: Crumb;
  title: ReactNode;
  /** Sits beside the title: a record's state. */
  badge?: ReactNode;
  /** One sentence on what this page is for. */
  purpose?: ReactNode;
  /** Counts and states, one line. */
  status?: ReactNode;
  /** The page's single main button. One, not a toolbar. */
  action?: ReactNode;
}): ReactElement {
  return (
    <header className="page-header">
      <div className="page-header-text">
        {crumb ? (
          <p className="page-eyebrow">
            <button type="button" className="linklike" onClick={crumb.onClick}>
              {crumb.label}
            </button>
          </p>
        ) : eyebrow ? (
          <p className="page-eyebrow">{eyebrow}</p>
        ) : null}
        <div className="page-title-row">
          {/* h2, not h1: the masthead's "Steward" is the h1, and the router
              moves focus to whichever heading carries data-route-heading. */}
          <h2 className="page-title" tabIndex={-1} data-route-heading>
            {title}
          </h2>
          {badge}
        </div>
        {purpose ? <p className="page-purpose">{purpose}</p> : null}
        {status ? <div className="page-status">{status}</div> : null}
      </div>
      {action ? <div className="page-header-action">{action}</div> : null}
    </header>
  );
}

export type NoteTone = 'info' | 'action' | 'problem';

export function Note({
  tone,
  title,
  children,
  why,
  action,
  role,
  id,
}: {
  tone: NoteTone;
  /** A short bold lead. Optional; most info notes do not need one. */
  title?: ReactNode;
  children?: ReactNode;
  /** The longer reason, folded away. */
  why?: ReactNode;
  /** The button that resolves an action note. */
  action?: ReactNode;
  /**
   * `status` for something that appeared because of what the reader did;
   * `alert` only for a problem that has just happened. Left off for notes
   * that are simply part of the page, which a screen reader reads in order.
   */
  role?: 'status' | 'alert';
  id?: string;
}): ReactElement {
  return (
    <div className={`note note-${tone}`} role={role} id={id} data-tone={tone}>
      <div className="note-body">
        {title ? <p className="note-title">{title}</p> : null}
        {children ? <div className="note-text">{children}</div> : null}
        {why ? (
          <details className="note-why">
            <summary>Why?</summary>
            <div>{why}</div>
          </details>
        ) : null}
      </div>
      {action ? <div className="note-cta">{action}</div> : null}
    </div>
  );
}
