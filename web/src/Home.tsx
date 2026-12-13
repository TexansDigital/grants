/**
 * The internal shell.
 *
 * Staff-facing, so it is dark and dense: what programs exist, what cycles are
 * open, and which form definition belongs to which stage. Every row here is
 * configuration, not applicant data -- the pipeline, review and award views are
 * later phases.
 */

import { useCallback, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { ApiError, api } from './api';
import type {
  CycleRow, FormSummary, ProgramRow, ReportRoundStatus, RequestUpdatesResult,
} from './api';
import { formatCents } from '../../src/lib/money';
import { formatDay } from './reportWording';
import { AwardsImport } from './AwardsImport';
import { NewProgram, NewCycle, CycleStatusButton } from './Configure';

interface Props {
  programs: ProgramRow[];
  cycles: CycleRow[];
  forms: FormSummary[];
  isAdmin: boolean;
  onOpenForm: (id: string) => void;
  /** The rubric builder for one program. */
  onOpenRubrics: (programId: string) => void;
  /** The decision-letter desk for one cycle. */
  onOpenLetters: (cycleId: string) => void;
  /** The offline scorecard fallback for one cycle. */
  onOpenScorecards: (cycleId: string) => void;
  /** Reviewer coverage, and the disclosures waiting on somebody. */
  onOpenCoverage: (cycleId: string) => void;
  /** Reload the configuration after a form is built or published. */
  onChanged: () => void;
}

export function Home({
  programs,
  cycles,
  forms,
  isAdmin,
  onOpenForm,
  onOpenRubrics,
  onOpenLetters,
  onOpenScorecards,
  onOpenCoverage,
  onChanged,
}: Props): ReactElement {
  const cyclesByProgram = new Map<string, CycleRow[]>();
  for (const c of cycles) {
    const list = cyclesByProgram.get(c.program_id) ?? [];
    list.push(c);
    cyclesByProgram.set(c.program_id, list);
  }
  const formsByProgram = new Map<string, FormSummary[]>();
  for (const f of forms) {
    const list = formsByProgram.get(f.program_id) ?? [];
    list.push(f);
    formsByProgram.set(f.program_id, list);
  }

  /*
   * Bumped whenever something the checklist counts may have changed: a form
   * built or published (via onChanged, which also reloads `forms`), or
   * update requests created. The checklist refetches on either.
   */
  const [roundKey, setRoundKey] = useState(0);
  const changed = useCallback(() => {
    setRoundKey((k) => k + 1);
    onChanged();
  }, [onChanged]);

  return (
    <>
        {programs.length === 0 && (
          <div className="state">
            <h1>No programs yet</h1>
            <p>
              A program holds its application rounds, forms and report questions. Add one with
              the button below.
            </p>
          </div>
        )}

        {programs.map((p) => {
          const programCycles = cyclesByProgram.get(p.id) ?? [];
          const programForms = formsByProgram.get(p.id) ?? [];
          return (
            <section className="panel" key={p.id}>
              <div className="panel-head">
                <h2 tabIndex={-1} data-route-heading>
                  {p.name}
                </h2>
                <span className={`badge badge-${p.status}`}>{p.status}</span>
                {p.fiscal_year !== null && <span className="meta">FY{p.fiscal_year}</span>}
                <span className="meta">{LATE_RULE[p.compliance_policy] ?? `Late reports: ${p.compliance_policy}`}</span>
                {isAdmin && (
                  /*
                   * A button, not an <a href>: every staff navigation goes
                   * through the client router.
                   */
                  <button
                    type="button"
                    className="btn secondary small"
                    onClick={() => onOpenRubrics(p.id)}
                  >
                    Scoring rubrics<span className="sr-only"> for {p.name}</span>
                  </button>
                )}
              </div>

              {/*
                THE CHECKLIST FIRST. The controls below are in the order the
                screen was built, not the order the job is done; this says
                which step is next and puts that step's one button beside it.
              */}
              {isAdmin && (
                <ReportRoundChecklist
                  programId={p.id}
                  forms={programForms}
                  refreshKey={roundKey}
                  onOpenForm={onOpenForm}
                  onChanged={changed}
                />
              )}

              <h3 id={`forms-${p.id}`}>Forms</h3>
              {isAdmin && <ReportFormControls programId={p.id} onChanged={changed} />}
              {programForms.length === 0 ? (
                <p className="meta">No forms yet.</p>
              ) : (
                <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Form</th>
                      <th scope="col">Used for</th>
                      <th scope="col">Version</th>
                      <th scope="col">Status</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {programForms.map((f) => (
                      <tr key={f.id}>
                        <th scope="row">{f.name}</th>
                        <td>
                          {f.kind === 'report'
                            ? 'Reporting back'
                            : `Applying${f.stage_name ? ` (${f.stage_name})` : ''}`}
                        </td>
                        <td className="num">{f.version}</td>
                        <td>
                          <span className={`badge badge-${f.status}`}>{FORM_STATUS[f.status] ?? f.status}</span>
                        </td>
                        <td className="row-actions">
                          <button type="button" className="btn small secondary" onClick={() => onOpenForm(f.id)}>
                            Read it<span className="sr-only"> {f.name}</span>
                          </button>
                          {isAdmin && f.kind === 'report' && f.status === 'draft' && (
                            <PublishButton formId={f.id} name={f.name} onChanged={changed} />
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              )}

              {isAdmin && (
                <RequestUpdatesPanel
                  programId={p.id}
                  formsSignature={programForms.map((f) => `${f.id}:${f.status}`).join('|')}
                  onDone={changed}
                />
              )}

              <h3>Application rounds</h3>
              {isAdmin && (
                <NewCycle programId={p.id} programName={p.name} onChanged={onChanged} />
              )}
              {programCycles.length === 0 ? (
                <p className="meta">
                  No application rounds yet. Nothing about this program is public until a round
                  exists and is opened.
                </p>
              ) : (
                <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Round</th>
                      <th scope="col">Opens</th>
                      <th scope="col">Closes</th>
                      <th scope="col">Status</th>
                      <th scope="col">Late drafts accepted</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {programCycles.map((c) => {
                      /*
                       * A DRAFT WHOSE CLOSE DATE HAS PASSED was never opened
                       * and never will be usefully: offered an Open button with
                       * no comment, it read as a round about to go live.
                       */
                      const lapsed =
                        c.status === 'draft' && Date.parse(c.closes_at) < Date.now();
                      return (
                      <tr key={c.id}>
                        <th scope="row">{c.name}</th>
                        {/* Central time, computed by the Worker so every
                            surface shows the same string. Storage is UTC. */}
                        <td>{c.opens_at_display}</td>
                        <td>{c.closes_at_display}</td>
                        <td>
                          <span className={`badge badge-${c.status}`}>{c.status}</span>
                          {lapsed && (
                            <span className="meta"> Never opened, and its dates have passed.</span>
                          )}
                        </td>
                        <td>
                          {c.draft_grace_hours === null || c.draft_grace_hours === 0
                            ? 'No'
                            : `Up to ${c.draft_grace_hours} hours after closing`}
                        </td>
                        <td className="row-actions">
                          {isAdmin && !lapsed && <CycleStatusButton cycle={c} onChanged={onChanged} />}
                          {isAdmin && (
                            // The decision-letter desk for this round.
                            <button
                              type="button"
                              className="btn secondary small"
                              onClick={() => onOpenLetters(c.id)}
                            >
                              Decision letters<span className="sr-only"> for {c.name}</span>
                            </button>
                          )}
                          {isAdmin && (
                            <button
                              type="button"
                              className="btn secondary small"
                              onClick={() => onOpenScorecards(c.id)}
                            >
                              Offline scoring<span className="sr-only"> for {c.name}</span>
                            </button>
                          )}
                          {isAdmin && (
                            // Coverage, and the conflict disclosures waiting on
                            // an admin.
                            <button
                              type="button"
                              className="btn secondary small"
                              onClick={() => onOpenCoverage(c.id)}
                            >
                              Reviewer coverage<span className="sr-only"> for {c.name}</span>
                            </button>
                          )}
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
              )}
            </section>
          );
        })}

        {/*
          Loading historical grants. Setup rather than day-to-day work, so it
          sits below the program it feeds.
        */}
        <div id="import-grants">
          <AwardsImport isAdmin={isAdmin} />
        </div>

        {/* Rare, so last: a new program is set up once a year at most. */}
        {isAdmin && <NewProgram onChanged={onChanged} />}

    </>
  );
}

/** The program's late-report rule, in the words a coordinator would use. */
const LATE_RULE: Record<string, string> = {
  block: 'A late report blocks that organization’s next application',
  warn: 'A late report is flagged on that organization’s next application',
  ignore: 'Late reports do not affect new applications',
};

const FORM_STATUS: Record<string, string> = {
  draft: 'draft',
  published: 'in use',
  retired: 'replaced',
};

/**
 * WHERE THE REPORT ROUND STANDS, as steps with done-states and one next
 * button. Built after the owner looked at this screen and said "hardly
 * anything helping you understand what to do" (2026-12).
 *
 * Every fact comes from the server's counts or the forms already on screen;
 * nothing is inferred from what this browser has clicked, so a second admin
 * sees the same checklist.
 */
function ReportRoundChecklist({
  programId,
  forms,
  refreshKey,
  onOpenForm,
  onChanged,
}: {
  programId: string;
  forms: FormSummary[];
  refreshKey: number;
  onOpenForm: (id: string) => void;
  onChanged: () => void;
}): ReactElement {
  const [round, setRound] = useState<ReportRoundStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const formsKey = forms.map((f) => `${f.id}:${f.status}`).join('|');

  useEffect(() => {
    const ac = new AbortController();
    setFailed(false);
    api
      .reportRound(programId, ac.signal)
      .then(setRound)
      .catch((e: unknown) => {
        if (!ac.signal.aborted) setFailed(true);
        void e;
      });
    return () => ac.abort();
  }, [programId, refreshKey, formsKey]);

  if (failed) {
    return (
      <p className="banner" role="alert">
        Could not work out where the report round stands. Reload the page to try again.
      </p>
    );
  }
  if (!round) return <p className="meta">Checking where the report round stands&hellip;</p>;

  const steps = roundSteps(round, forms, programId);
  const doneCount = steps.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done) ?? null;

  return (
    <section className="round-checklist" aria-labelledby={`round-${programId}`}>
      <h3 id={`round-${programId}`}>Collecting grant reports</h3>
      <p className="meta">
        {next === null
          ? 'Every step is done.'
          : `${doneCount} of ${steps.length} steps done. Next: ${next.title.toLowerCase()}.`}
      </p>
      <ol className="round-steps">
        {steps.map((s) => {
          const isNext = s === next;
          return (
            <li
              key={s.key}
              className={s.done ? 'is-done' : isNext ? 'is-next' : 'is-waiting'}
              aria-current={isNext ? 'step' : undefined}
            >
              <span className="round-mark" aria-hidden="true">
                {s.done ? '✓' : isNext ? '→' : ''}
              </span>
              <div className="round-body">
                <p className="round-title">
                  {s.title}
                  <span className="sr-only">{s.done ? ' (done)' : isNext ? ' (next)' : ' (not yet)'}</span>
                </p>
                <p className="meta">{s.detail}</p>
                {s.warning && (
                  <p className="meta strong" data-overdue="true">
                    {s.warning}
                  </p>
                )}
                {isNext && s.action && (
                  <StepAction
                    action={s.action}
                    programId={programId}
                    onOpenForm={onOpenForm}
                    onChanged={onChanged}
                  />
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

type StepActionSpec =
  | { kind: 'scroll'; target: string; label: string }
  | { kind: 'link'; href: string; label: string }
  | { kind: 'build'; label: string }
  | { kind: 'publish'; formId: string; name: string };

interface RoundStep {
  key: string;
  title: string;
  done: boolean;
  detail: string;
  warning?: string | undefined;
  action?: StepActionSpec | undefined;
}

/**
 * The steps, from counts. PURE and exported so the rules can be tested
 * without a browser: each `done` is a claim the screen makes to staff.
 */
export function roundSteps(
  round: ReportRoundStatus,
  forms: FormSummary[],
  programId: string,
): RoundStep[] {
  const reportForms = forms.filter((f) => f.kind === 'report');
  const published = reportForms
    .filter((f) => f.status === 'published')
    .sort((a, b) => b.version - a.version)[0];
  const draft = reportForms
    .filter((f) => f.status === 'draft' && f.version > (published?.version ?? 0))
    .sort((a, b) => b.version - a.version)[0];
  const stale = round.metricsChangedSinceForm === true;
  const r = round.reports;
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  const grantsDone = round.grants > 0;
  const builtDone = (published !== undefined || draft !== undefined) && !stale;
  const publishedDone = published !== undefined && draft === undefined && !stale;
  const askedDone = r.total > 0;
  const emailedDone = askedDone && r.neverEmailed === 0 && r.waitingForForm === 0;
  const reviewedDone = askedDone && r.owed === 0 && r.filed === 0;

  return [
    {
      key: 'grants',
      title: 'Load the grants',
      done: grantsDone,
      detail: grantsDone
        ? `${plural(round.grants, 'grant')} in this program.`
        : 'No grants yet. Load last year’s grants from a spreadsheet.',
      action: { kind: 'scroll', target: 'import-grants', label: 'Go to the spreadsheet import' },
    },
    {
      key: 'build',
      title: 'Build the report questions',
      done: builtDone,
      detail: stale
        ? 'The questions were changed after the last form was built, so that form asks the old ones.'
        : builtDone
          ? `Version ${(draft ?? published)!.version}, built from ${plural(round.metrics, 'question')}.`
          : round.metrics === 0
            ? 'This program has no report questions yet. Ask Adam to load them.'
            : `${plural(round.metrics, 'question')} ready to build into a form.`,
      action: round.metrics > 0 ? { kind: 'build', label: 'Build the report form' } : undefined,
    },
    {
      key: 'publish',
      title: 'Read and publish the form',
      done: publishedDone,
      detail: publishedDone
        ? `Version ${published!.version} is in use. Its wording can no longer change.`
        : draft
          ? `Version ${draft.version} is a draft. Read it, then publish it. Publishing freezes the wording.`
          : 'Build the form first.',
      action: draft ? { kind: 'publish', formId: draft.id, name: draft.name } : undefined,
    },
    {
      key: 'ask',
      title: 'Choose who to ask and the due date',
      done: askedDone,
      detail: askedDone
        ? `${plural(r.total, 'report')} requested${r.nextDue ? `, next due ${formatDay(r.nextDue)}` : ''}.`
        : 'Pick the grants and a due date. Nothing is emailed by this step.',
      action: { kind: 'scroll', target: `ask-grantees-${programId}`, label: 'Choose grants and a date' },
    },
    {
      key: 'email',
      title: 'Email the grantees',
      done: emailedDone,
      detail: !askedDone
        ? 'Comes after the requests exist.'
        : emailedDone
          ? 'Everyone asked has been emailed. Reminders follow the schedule on the Reports screen.'
          : r.neverEmailed > 0
            ? `${plural(r.neverEmailed, 'report')} not emailed yet. Preview the emails, then send them.`
            : 'Nothing to send until the form is published.',
      warning:
        (r.waitingForForm > 0
          ? `${plural(r.waitingForForm, 'report')} cannot be emailed until a report form is published. `
          : '') +
          (r.organizationsWithNoContact > 0
            ? `${plural(r.organizationsWithNoContact, 'organization')} ${r.organizationsWithNoContact === 1 ? 'has' : 'have'} nobody to email.`
            : '') || undefined,
      action: { kind: 'link', href: '/reporting#email-grantees', label: 'Preview the emails' },
    },
    {
      key: 'review',
      title: 'Review the reports as they arrive',
      done: reviewedDone,
      detail: !askedDone
        ? 'Comes last.'
        : `${r.filed} waiting for you, ${r.accepted} accepted, ${r.owed} still to come.`,
      action: { kind: 'link', href: '/reporting', label: 'Open Grants → Reports' },
    },
  ];
}

function StepAction({
  action,
  programId,
  onOpenForm,
  onChanged,
}: {
  action: StepActionSpec;
  programId: string;
  onOpenForm: (id: string) => void;
  onChanged: () => void;
}): ReactElement {
  if (action.kind === 'link') {
    return (
      <p>
        <a className="btn small" href={action.href}>
          {action.label}
        </a>
      </p>
    );
  }
  if (action.kind === 'scroll') {
    return (
      <p>
        <button
          type="button"
          className="btn small"
          onClick={() => {
            const el = document.getElementById(action.target);
            el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            el?.querySelector<HTMLElement>('input, button, select, textarea')?.focus({ preventScroll: true });
          }}
        >
          {action.label}
        </button>
      </p>
    );
  }
  if (action.kind === 'build') {
    return <ReportFormControls programId={programId} onChanged={onChanged} primary />;
  }
  return (
    <p className="row-actions">
      <button type="button" className="btn small secondary" onClick={() => onOpenForm(action.formId)}>
        Read it first
      </button>
      <PublishButton formId={action.formId} name={action.name} onChanged={onChanged} />
    </p>
  );
}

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
function RequestUpdatesPanel({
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
      <h3>Ask grantees for a report</h3>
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
            Next: <a href="/reporting#email-grantees">Grants &rarr; Reports, Email grantees</a>.
            Preview the emails to read exactly what each organization will receive, then send
            them. The first email can go today.
          </p>
        </div>
      )}
    </section>
  );
}

/**
 * Build a draft report form from this program's impact metrics.
 *
 * Always a DRAFT. Publishing is a second, separate press, because a published
 * form can never be edited again -- and an admin who has not read the generated
 * wording should not be one click from freezing it.
 */
function ReportFormControls({
  programId,
  onChanged,
  primary = false,
}: {
  programId: string;
  onChanged: () => void;
  /** True inside the checklist, where this is the next step's one button. */
  primary?: boolean;
}): ReactElement {
  /*
   * SAY WHAT IT DID. This returned to idle on success and showed nothing: the
   * new draft appears in a table lower down the page, below the fold on a
   * laptop, so an admin who pressed it saw a button stop being busy and
   * nothing else. They pressed it again. Three identical drafts in preview is
   * how that was found, and it was found by a person rather than by any test
   * here -- a silent success is indistinguishable from a silent failure, and
   * the only honest fix is for the control to report.
   */
  const [state, setState] = useState<
    | { kind: 'idle' }
    | { kind: 'working' }
    | { kind: 'built'; version: number; fieldCount: number }
    | { kind: 'error'; message: string }
  >({ kind: 'idle' });

  const build = useCallback(async () => {
    setState({ kind: 'working' });
    try {
      const out = await api.buildReportForm(programId);
      setState({ kind: 'built', version: out.version, fieldCount: out.fieldCount });
      onChanged();
    } catch (e) {
      setState({
        kind: 'error',
        message: e instanceof ApiError ? e.message : 'That did not work. Try again.',
      });
    }
  }, [onChanged, programId]);

  return (
    <p className="meta">
      <button
        type="button"
        className={primary ? 'btn small' : 'btn small secondary'}
        disabled={state.kind === 'working'}
        onClick={build}
      >
        {state.kind === 'working' ? 'Building…' : 'Build the report form from this program\u2019s questions'}
      </button>
      {state.kind === 'built' && (
        <span className="meta strong" role="status">
          {' '}Draft version {state.version} built, with {state.fieldCount} question
          {state.fieldCount === 1 ? '' : 's'}. Read it, then publish it: both buttons are in
          the checklist above and in the Forms table. Pressing this again makes another draft.
        </span>
      )}
      {state.kind === 'error' && (
        <span className="meta strong" role="alert" data-overdue="true">
          {state.message}
        </span>
      )}
    </p>
  );
}

/**
 * Publish a draft report form.
 *
 * The confirm is not decoration. Publishing freezes the wording for good AND
 * opens every report obligation that has been waiting for a form -- which,
 * after an awards import, is every grant in the program. Both of those are
 * worth one deliberate pause.
 */
function PublishButton({
  formId,
  name,
  onChanged,
}: {
  formId: string;
  name: string;
  onChanged: () => void;
}): ReactElement {
  const [state, setState] = useState<
    { kind: 'idle' } | { kind: 'working' } | { kind: 'error'; message: string }
  >({ kind: 'idle' });

  const publish = useCallback(async () => {
    const ok = window.confirm(
      'Publishing freezes this wording permanently and opens every report that has been ' +
        'waiting for a form. Continue?',
    );
    if (!ok) return;
    setState({ kind: 'working' });
    try {
      const out = await api.publishForm(formId);
      window.alert(
        out.periodsAttached === 0
          ? 'Published. No reports were waiting for a form.'
          : `Published, and ${out.periodsAttached} report${
              out.periodsAttached === 1 ? ' is' : 's are'
            } now open to their grantees.`,
      );
      setState({ kind: 'idle' });
      onChanged();
    } catch (e) {
      setState({
        kind: 'error',
        message: e instanceof ApiError ? e.message : 'That did not work. Try again.',
      });
    }
  }, [formId, onChanged]);

  return (
    <>
      <button
        type="button"
        className="btn small"
        disabled={state.kind === 'working'}
        onClick={publish}
      >
        {state.kind === 'working' ? 'Publishing…' : 'Publish'}
        <span className="sr-only"> {name}</span>
      </button>
      {state.kind === 'error' && (
        <span className="meta strong" role="alert" data-overdue="true">
          {state.message}
        </span>
      )}
    </>
  );
}
