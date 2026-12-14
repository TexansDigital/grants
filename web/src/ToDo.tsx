/**
 * What needs you.
 *
 * WHY THIS IS THE LANDING PAGE. Before this screen, opening the platform put
 * you on the pipeline: a table of applications, which during the eleven months
 * of the year when no cycle is open is a table of nothing. The work that was
 * actually outstanding -- a nonprofit waiting in the claims queue, a report
 * filed three weeks ago that nobody has read, a financial statement about to
 * be destroyed -- each lived on its own tab and raised no hand. One person runs
 * this. A system that holds obligations and does not surface them is making
 * that person's memory the backup for other organizations' funding.
 *
 * WHAT THE SCREEN PROMISES. If this list is empty, nothing is outstanding.
 * That promise is the whole value, and it is why this is deliberately a short
 * list of deadlines rather than a dashboard: the moment it includes fourteen
 * standing data-quality notes, "empty" stops meaning anything and people stop
 * reading it.
 *
 * It does not ask you to configure it, filter it, or choose a view. It is a
 * list, in the order the work should be done, and every row is a link to the
 * place the work happens.
 */

import { useEffect, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { ApiError, api } from './api';
import type { TodoItem } from './api';
import { PageHeader } from './PageHeader';

interface Props {
  onNavigate: (path: string) => void;
  /**
   * Whether the reader is an admin, and it changes what the empty state may
   * CLAIM rather than what it shows.
   *
   * src/lib/todo.ts gates two of its three sources on the admin role --
   * past-grantee claims and the retention schedule are both ADMIN_ONLY -- so
   * for a reviewer those queries never run. The empty state nonetheless said
   * "No unanswered claims, no reports to read, nothing overdue, and no files
   * near destruction. This list covers all four", which asserted three
   * all-clears about queues that were not consulted and that the reader is
   * not permitted to see. On the landing page. CLAUDE.md: no false green
   * lights.
   */
  isAdmin: boolean;
}

/*
 * The headings. Plain language on purpose: "Needs you now" is what a person
 * would say, and "P1" is what a ticket system would say.
 */
const GROUPS: { urgency: TodoItem['urgency']; heading: string; blurb: string }[] = [
  {
    urgency: 'now',
    heading: 'Needs you now',
    blurb: 'Somebody is waiting on the Foundation, or a date has already passed.',
  },
  {
    urgency: 'soon',
    heading: 'Coming up',
    blurb: 'Nothing is late yet. These are the dates close enough to plan around.',
  },
  {
    urgency: 'watch',
    heading: 'Keep an eye on',
    blurb: 'No action today.',
  },
];

/** A word for the kind, shown as the row's badge. */
const KIND_LABEL: Record<TodoItem['kind'], string> = {
  claim: 'Claim',
  report_filed: 'Filed',
  report_overdue: 'Overdue',
  report_due: 'Due',
  /*
   * "Keeping", not "File". A retention row sat directly under a "Filed" row
   * -- two badges three characters apart meaning opposite things, in a fixed
   * column whose whole purpose is to be scanned.
   */
  files_due: 'Keeping',
  emails_due: 'Email',
  report_form: 'Form',
  email_refused: 'Not delivered',
};

/*
 * The verb on each row's button. Named by what the person is about to do
 * rather than where they are about to go, because "Reporting" is a tab and
 * "Read the report" is the job.
 */
const KIND_ACTION: Record<TodoItem['kind'], string> = {
  claim: 'Review claim',
  report_filed: 'Read report',
  report_overdue: 'Open report',
  report_due: 'Open report',
  /*
   * The button goes to the retention screen, not to the document, and the
   * rule above is that the label names the job rather than a destination --
   * so naming a destination it does not even reach was doubly wrong.
   */
  files_due: 'Review retention',
  emails_due: 'Preview the emails',
  report_form: 'Open the form',
  email_refused: 'Check the address',
};

export function ToDo({ onNavigate, isAdmin }: Props): ReactElement {
  const [items, setItems] = useState<TodoItem[] | null>(null);
  /*
   * Whether the list is the WHOLE list. It is true for the next decade at this
   * Foundation's volume, and the screen's one promise collapses the moment it
   * is false and unsaid.
   */
  const [complete, setComplete] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    const c = new AbortController();
    void (async () => {
      try {
        const out = await api.todo(c.signal);
        setItems(out.items);
        setComplete(out.complete);
        setError(null);
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
        setError(e instanceof ApiError ? e : new ApiError(0, 'INTERNAL', String(e), null));
      }
    })();
    return () => c.abort();
  }, []);

  if (error) {
    /*
     * A FAILURE HERE MUST NOT LOOK LIKE AN EMPTY LIST. This screen's one
     * promise is that nothing outstanding is missing from it, so the failure
     * state has to read as a failure. "You're all caught up" over a request
     * that never answered would be the worst lie in the system.
     */
    return (
      <>
      <TodoHeader status="Could not load" />
      <section className="panel">
        <p role="alert" className="todo-failed">
          This list could not be loaded, so it is not showing anything — including anything that
          might be outstanding. Reload the page. If it keeps failing, check Grants → Reports and
          Organizations → Past grantee claims directly.
        </p>
        <p className="meta">{error.message}</p>
      </section>
      </>
    );
  }

  if (items === null) {
    return (
      <TodoHeader status="Loading…" />
    );
  }

  if (items.length === 0 && complete) {
    return (
      <>
      <TodoHeader status="Nothing waiting" />
      <section className="panel">
        <div className="empty">
          <p>Nothing is waiting on you.</p>
          {isAdmin ? (
            <p className="meta">
              No unanswered claims, no reports to read or email about, no report form waiting
              to be published, no email that failed to arrive, nothing overdue, and no files
              near destruction. If this list is empty, all of those are clear.
            </p>
          ) : (
            /*
              A reviewer is told what this list DOES cover for them, and sent
              to the one place that holds their actual work. Claiming the
              claims queue and the retention schedule are clear would be
              claiming it about queries that never ran.
            */
            <p className="meta">
              Nothing here is waiting on you. Applications you have been asked to score are
              under My reviews.
            </p>
          )}
        </div>
      </section>
      </>
    );
  }

  return (
    <>
      <TodoHeader
        status={
          <>
            <span>
              <strong>{items.length}</strong> {items.length === 1 ? 'thing' : 'things'} waiting
            </span>
            {GROUPS.map((g) => {
              const n = items.filter((i) => i.urgency === g.urgency).length;
              return n > 0 ? (
                <span key={g.urgency}>
                  {n} {g.heading.toLowerCase()}
                </span>
              ) : null;
            })}
          </>
        }
      />
    <section className="panel">

      {complete ? null : (
        <p role="status" className="todo-partial">
          There are more grant reports than this list can hold, so this is not all of them. Open
          Grants → Reports for the full picture.
        </p>
      )}

      {GROUPS.map((group) => {
        const rows = items.filter((i) => i.urgency === group.urgency);
        if (rows.length === 0) return null;
        return (
          <div key={group.urgency} className="todo-group">
            <h3>{group.heading}</h3>
            <p className="meta">{group.blurb}</p>
            <ul className="todo-list">
              {rows.map((item) => (
                <li key={item.id} className="todo-item" data-urgency={item.urgency}>
                  <span className={`badge${item.kind === 'report_overdue' || item.kind === 'email_refused' ? ' badge-danger' : ''}`}>
                    {KIND_LABEL[item.kind]}
                  </span>
                  <div className="todo-text">
                    <p className="todo-who">{item.title}</p>
                    <p className="todo-what">{item.detail}</p>
                  </div>
                  {item.href === null ? null : (
                    /*
                     * A button, not an anchor, because navigation here is
                     * client-side. The visible label names the job rather than
                     * the destination, and the accessible name adds the
                     * organization -- a screen reader listing the controls on
                     * this page otherwise reads "Open report" eleven times with
                     * nothing to tell them apart.
                     */
                    <button
                      type="button"
                      className="btn small"
                      aria-label={`${KIND_ACTION[item.kind]} — ${item.title}`}
                      onClick={() => onNavigate(item.href as string)}
                    >
                      {KIND_ACTION[item.kind]}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
    </>
  );
}

/*
 * The same header in every state of this screen -- loading, failed, empty
 * and full -- so the page does not change shape under the reader while it
 * loads.
 */
function TodoHeader({ status }: { status: ReactNode }): ReactElement {
  return (
    <PageHeader
      eyebrow="Start here"
      title="To do"
      purpose="Everything waiting on somebody at the Foundation, most urgent first. Each button opens the page where that job is done."
      status={status}
    />
  );
}
