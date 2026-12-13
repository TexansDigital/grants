/**
 * Starting a report round: choose which grants are asked and when the report
 * is due.
 *
 * LIVES ON THE REPORTS SCREEN (2026-12). It was on Programs, under the forms
 * table, which is where it was built rather than where the job is done: the
 * team goes to Reports to run a reporting round, and found the email step
 * there but not the step before it. One start point per job; the Programs
 * checklist links here instead of carrying its own copy.
 */
import { useCallback, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { ApiError, api } from './api';
import type { RequestUpdatesResult } from './api';
import { formatCents } from '../../src/lib/money';
import { formatDay } from './reportWording';
import { scrollToFragment } from './scrollToFragment';

/**
 * Ask grantees for a report, with a due date the Foundation chooses.
 *
 * WHY A DRY RUN IS THE DEFAULT AND THE ONLY FIRST STEP. Pressing this creates
 * an obligation against somebody else's grant, with a date they will be held
 * to, for every grant in a window at once. Thirteen of them is one press. So
 * the first press only ever counts, names the organizations, and shows what
 * would be skipped; the second one writes.
 *
 * The window is AWARD DATES rather than a fiscal year, because an award does
 * not carry a fiscal year -- and because it means nobody has to agree with this
 * software about when their year starts.
 */
export function RequestUpdatesPanel({
  programId,
  formsSignature,
  onDone,
}: {
  programId: string;
  /** Changes when a form is built or published; a plan read before that is stale. */
  formsSignature: string;
  onDone: () => void;
}): ReactElement {
  const [from, setFrom] = useState('2025-01-01');
  const [to, setTo] = useState('2025-12-31');
  const [label, setLabel] = useState('2025 grant update');
  const [due, setDue] = useState('');
  const [state, setState] = useState<
    | { kind: 'idle' }
    | { kind: 'working' }
    | { kind: 'planned'; plan: RequestUpdatesResult }
    | { kind: 'done'; plan: RequestUpdatesResult }
    | { kind: 'error'; message: string }
  >({ kind: 'idle' });

  const run = useCallback(
    async (dryRun: boolean) => {
      setState({ kind: 'working' });
      try {
        const plan = await api.requestUpdates(programId, {
          awardedFrom: from, awardedTo: to, label, dueDate: due, dryRun,
        });
        setState({ kind: dryRun ? 'planned' : 'done', plan });
        if (!dryRun) onDone();
      } catch (e) {
        setState({
          kind: 'error',
          message: e instanceof ApiError ? e.message : 'That did not work. Try again.',
        });
      }
    },
    [programId, from, to, label, due, onDone],
  );

  /*
   * CHANGING A FIELD THROWS THE PLAN AWAY.
   *
   * The plan is a statement about the four values that produced it. Leaving it
   * on screen after one of them changes made the panel lie at the worst
   * possible moment: the confirm dialog quotes `plan.dueDate` from the dry
   * run, while the write sends the CURRENT `due`. Run a dry run with one date,
   * change the date, press the button, and you are asked to confirm a date
   * that is not the one being written -- against thirteen grants, on an action
   * that cannot be re-dated afterwards, because a second run skips every award
   * that already has a period.
   *
   * The panel's whole promise is "nothing is written until you have seen the
   * list". A list computed from values that no longer apply is not that list.
   */
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setState((prev) => (prev.kind === 'idle' ? prev : { kind: 'idle' }));
  };

  /*
   * A FORM PUBLISHED SINCE THE DRY RUN makes the dry run wrong: it said "no
   * report form is published" and kept saying so after one was (found by the
   * 2026-12 review). Same rule as editing a field: the plan is thrown away.
   */
  useEffect(() => {
    setState((prev) => (prev.kind === 'planned' ? { kind: 'idle' } : prev));
  }, [formsSignature]);

  const plan = state.kind === 'planned' ? state.plan : null;
  const done = state.kind === 'done' ? state.plan : null;
  const dueInDays =
    /^\d{4}-\d{2}-\d{2}$/.test(due)
      ? Math.round((Date.parse(`${due}T00:00:00Z`) - Date.now()) / 86_400_000)
      : null;

  return (
    <section className="request-updates" id={`ask-grantees-${programId}`}>
      <p className="meta">
        Creates one report request per grant awarded between these dates, due on the date you
        set. Nothing is saved until you have seen the list, and nothing is emailed by this.
      </p>

      <div className="request-updates-fields">
        <label>
          Grants awarded from
          <input type="date" value={from} onChange={(e) => edit(setFrom)(e.target.value)} />
        </label>
        <label>
          to
          <input type="date" value={to} onChange={(e) => edit(setTo)(e.target.value)} />
        </label>
        <label>
          What the grantee sees it called
          <input
            type="text"
            value={label}
            onChange={(e) => edit(setLabel)(e.target.value)}
            placeholder="2025 grant update"
          />
        </label>
        <label>
          Due
          <input
            type="date"
            value={due}
            aria-describedby={`due-help-${programId}`}
            onChange={(e) => edit(setDue)(e.target.value)}
          />
        </label>
      </div>
      <p className="meta" id={`due-help-${programId}`}>
        {dueInDays !== null && dueInDays < 28
          ? `That is ${dueInDays} day${dueInDays === 1 ? '' : 's'} away. Most nonprofits need ` +
            'four to eight weeks to gather figures from their program staff.'
          : 'Give grantees four to eight weeks. The due date cannot be changed in bulk afterwards, ' +
            'only one report at a time.'}
      </p>

      <p className="meta">
        <button
          type="button"
          className="btn small secondary"
          disabled={state.kind === 'working'}
          onClick={() => void run(true)}
        >
          {state.kind === 'working' ? 'Checking…' : 'Show me who would be asked'}
        </button>
      </p>

      {state.kind === 'error' && (
        <p className="meta strong" role="alert" data-overdue="true">
          {state.message}
        </p>
      )}

      {plan && (
        <div className="request-updates-plan">
          {plan.formDefinitionId === null && (
            /*
             * Stated rather than blocking. The obligation is real and dated
             * either way; it simply cannot be filled in until a form exists,
             * and refusing to let the Foundation decide WHO to ask before they
             * have decided WHAT to ask would be the wrong order.
             */
            <p className="meta strong" data-overdue="true">
              No report form is published for this program yet, so these grantees will have
              nothing to fill in until one is. The request is still created with its date.
            </p>
          )}
          <p className="meta">
            <strong>
              {plan.willAsk.length === 0
                ? 'No grants would be asked.'
                : `${plan.willAsk.length} grant${plan.willAsk.length === 1 ? '' : 's'} would be asked, due ${formatDay(plan.dueDate)}.`}
            </strong>
          </p>
          {plan.willAsk.length > 0 && (
            <ul className="meta">
              {plan.willAsk.map((r) => (
                <li key={r.awardId}>
                  {r.organizationName} — {formatCents(r.awardedAmountCents)}
                </li>
              ))}
            </ul>
          )}
          {plan.skipped.length > 0 && (
            <>
              <p className="meta">Skipped:</p>
              <ul className="meta">
                {plan.skipped.map((r) => (
                  <li key={r.awardId}>
                    {r.organizationName} — {r.skipped}
                  </li>
                ))}
              </ul>
            </>
          )}
          {plan.willAsk.length > 0 && (
            <button
              type="button"
              className="btn small"
              onClick={() => {
                const ok = window.confirm(
                  `Ask ${plan.willAsk.length} organization(s) for an update, due ${formatDay(plan.dueDate)}? ` +
                    'They will be able to file as soon as this is done.',
                );
                if (ok) void run(false);
              }}
            >
              Ask {plan.willAsk.length} organization{plan.willAsk.length === 1 ? '' : 's'}
            </button>
          )}
        </div>
      )}

      {/*
        WHAT TO DO NEXT, and it used to be wrong in the way that does damage.
        This said "tell those organizations to go to the past-grantee page and
        we will connect them" -- but the organizations this asks have ALREADY
        got grantee logins, created by the awards import. A coordinator
        following the screen would have sent thirteen nonprofits to /tell-us,
        producing thirteen duplicate claims and thirteen confused grantees.
        Found by a usability review walking the real screen in 2026-12.

        The honest next step is the reminders panel, where the letters are
        previewed and sent on purpose. Nothing has been emailed by this.
      */}
      {done && (
        <div className="meta strong" role="status">
          <p>
            {done.created} update request{done.created === 1 ? '' : 's'} created, due{' '}
            {formatDay(done.dueDate)}. <strong>Nothing has been emailed yet.</strong>
          </p>
          <p>
            {/* A button, not <a href="/reporting#email-grantees">: this panel
                now lives on that same page, and the link reloaded the whole
                app to scroll a few hundred pixels. */}
            Next:{' '}
            <button
              type="button"
              className="linklike"
              onClick={() => scrollToFragment('#email-grantees')}
            >
              Email grantees
            </button>
            , just below. Preview the emails to read exactly what each organization will receive,
            then send them. The first email can go today.
          </p>
        </div>
      )}
    </section>
  );
}
