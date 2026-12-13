/**
 * One nonprofit, and everything the Foundation knows about them.
 *
 * WHAT THIS REPLACES. CLAUDE.md says the institutional memory -- "this org
 * has applied three times, was funded once for $25,000, filed both reports on
 * time" -- currently lives in one person's head. This is where it lives
 * instead. It is also the only screen that can answer the question the
 * Foundation is actually blocked on this month: has anybody at this nonprofit
 * got a login, and if not, nothing automated will ever reach them.
 *
 * THAT ANSWER IS AT THE TOP, NOT BURIED IN THE CONTACTS TABLE. A grantee with
 * no account is invisible to every reminder in the system, and the failure
 * mode is silent: the report goes overdue, the nightly job finds nobody to
 * email, and the desk shows a red row that nobody caused. So it is a banner,
 * phrased as what somebody has to do rather than as a status.
 */

import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { ApiError, api } from './api';
import type { OrganizationContact, OrganizationOverview, SignInAccount } from './api';
import { Note, PageHeader } from './PageHeader';
import { scrollToFragment } from './scrollToFragment';
import { formatCents } from '../../src/lib/money';
import { formatDay } from './reportWording';

interface Props {
  organizationId: string;
  onNavigate: (path: string) => void;
}

/*
 * The house date helper, not a local slice.
 *
 * These four screens each kept a private `iso.slice(0, 10)`, so the
 * compliance desk said a report was due "December 31, 2025" and the award
 * page for the same grant said "2025-12-31" -- one person moving between them
 * all day, looking at two products. formatDay also pins the rendering to UTC,
 * for the reason its own docblock gives: a calendar date rendered in Central
 * lands on the previous day, and a grant running to 31 December displayed as
 * ending the 30th.
 */
function day(iso: string | null): string {
  return formatDay(iso) || '—';
}

/** An EIN as it is printed on a Form 990. Stored as nine digits. */
function formatEin(ein: string | null): string {
  if (!ein) return '—';
  return /^\d{9}$/.test(ein) ? `${ein.slice(0, 2)}-${ein.slice(2)}` : ein;
}

export function OrganizationDetail({ organizationId, onNavigate }: Props): ReactElement {
  const [data, setData] = useState<OrganizationOverview | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  // Bumped after an address change, so the page shows what is now true.
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const c = new AbortController();
    void (async () => {
      try {
        setData(await api.organization(organizationId, c.signal));
        setError(null);
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
        setError(e instanceof ApiError ? e : new ApiError(0, 'INTERNAL', String(e), null));
      }
    })();
    return () => c.abort();
  }, [organizationId, reloadKey]);

  if (error) {
    return (
      <section className="panel">
        <h2 tabIndex={-1} data-route-heading>Organization</h2>
        <p className="banner danger" role="alert">{error.message}</p>
      </section>
    );
  }
  if (!data) {
    return (
      <section className="panel">
        <h2 tabIndex={-1} data-route-heading>Organization</h2>
        <p className="meta">Loading…</p>
      </section>
    );
  }

  const funded = data.awards.length;
  const overdue = data.awards.reduce((n, a) => n + a.reportsOverdue, 0);
  const canSignIn = data.signIns.length > 0;

  return (
    <>
      <PageHeader
        crumb={{ label: 'Organizations', onClick: () => onNavigate('/organizations') }}
        title={data.legalName}
        badge={<span className={`badge badge-${data.status}`}>{data.status}</span>}
        purpose="Everything the Foundation knows about this nonprofit: its grants, its applications, and who can sign in for it."
        status={
          <>
            <span>
              <strong>{funded}</strong> {funded === 1 ? 'grant' : 'grants'} ·{' '}
              <strong>{formatCents(data.totalAwardedCents)}</strong> awarded
            </span>
            <span>
              {overdue === 0 ? 'No reports overdue' : <strong>{overdue} reports overdue</strong>}
            </span>
            <span>Last signed in: {data.lastSignInAt ? day(data.lastSignInAt) : 'never'}</span>
          </>
        }
      />

      {/*
        A MERGED RECORD SAYS SO FIRST. Everything below it is the history of
        a record that is no longer the live one, and somebody who reads the
        grants without reading this would draw conclusions from a duplicate.
      */}
      {data.mergedIntoId ? (
        <Note
          tone="problem"
          title={<>This record was merged into {data.mergedIntoName}.</>}
          action={
            <button
              type="button"
              className="btn small"
              onClick={() => onNavigate(`/organizations/${data.mergedIntoId}`)}
            >
              Open the live record
            </button>
          }
        >
          <p>What follows is kept for the audit trail only.</p>
        </Note>
      ) : null}

      {/*
        THE BLOCKING QUESTION, ABOVE THE FACTS. Only for a grantee: "nobody
        has signed in" is a problem for an organization that owes a report and
        merely a fact for one that has only ever applied.

        IT USED TO SAY "ask them to claim their grant at the public site",
        which was wrong for every 2025 grantee: the import already made their
        account, and a claim would have queued a duplicate for review. What
        the reader can actually do is check the address the report email will
        go to. Only an organization with NO account is sent to the claim page.
      */}
      {funded > 0 && data.lastSignInAt === null && !data.mergedIntoId ? (
        canSignIn ? (
          <Note
            tone="action"
            title="Nobody here has signed in yet"
            action={
              <button
                type="button"
                className="btn small secondary"
                onClick={() => scrollToFragment('#sign-ins')}
              >
                Check the address
              </button>
            }
            why={
              <>
                Steward has never seen anybody from this organization sign in, so nothing yet
                shows that our emails reach them. The account was created by the grant import,
                not by anybody there, so the address has never been tested. If a report email is
                refused, it appears on To do.
              </>
            }
          >
            <p>
              Report emails go to the address under <strong>Who can sign in</strong>. Check it
              before you send.
            </p>
          </Note>
        ) : (
          <Note
            tone="problem"
            title="Nobody can sign in for this organization"
            why={
              <>
                Their grant was imported without an email address, so there is nobody for a
                report email to go to. A claim made at the public page is reviewed under Past
                grantees before it creates an account.
              </>
            }
          >
            <p>
              No report email can reach them. Write to them yourself and ask them to tell us who
              they are at the <strong>/tell-us</strong> page.
            </p>
          </Note>
        )
      ) : null}

      <section className="panel" aria-labelledby="org-details-heading">
        <div className="panel-head">
          <h2 id="org-details-heading">Details</h2>
        </div>
        <dl className="facts">
          <div>
            <dt>EIN</dt>
            <dd>
              {formatEin(data.ein)}
              {data.ein && !data.einVerifiedAt ? (
                <span className="badge">Unverified</span>
              ) : null}
            </dd>
          </div>
          <div>
            <dt>Annual budget</dt>
            <dd>
              {data.annualOperatingBudgetCents === null
                ? '—'
                : formatCents(data.annualOperatingBudgetCents)}
            </dd>
          </div>
          <div>
            <dt>Website</dt>
            <dd>
              {data.website ? (
                /*
                 * noreferrer as well as noopener: this is a URL a stranger
                 * typed into a public form, and the referrer would otherwise
                 * tell their site which internal page it was clicked from.
                 */
                <a href={data.website} target="_blank" rel="noopener noreferrer">
                  {data.website.replace(/^https?:\/\//, '')}
                </a>
              ) : (
                '—'
              )}
            </dd>
          </div>
        </dl>

        {data.mission ? (
          <>
            <h3 className="after-facts">Mission</h3>
            <p>{data.mission}</p>
          </>
        ) : null}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Grants</h2>
          {funded > 0 ? <span className="count">{funded}</span> : null}
        </div>
        {funded === 0 ? (
          <p className="empty-reason">
            This organization has never been funded. If they have applied, their applications are
            below.
          </p>
        ) : (
          <div className="table-scroll">
            <table>
              <caption className="sr-only">Every grant made to this organization</caption>
              <thead>
                <tr>
                  <th scope="col">Awarded</th>
                  <th scope="col">Program</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Reporting</th>
                </tr>
              </thead>
              <tbody>
                {data.awards.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <button
                        type="button"
                        className="rowlink"
                        aria-label={`Open the grant awarded ${day(a.awardedAt)}`}
                        onClick={() => onNavigate(`/awards/${a.id}`)}
                      >
                        {day(a.awardedAt)}
                      </button>
                      <span className="meta">{a.status}</span>
                    </td>
                    <td>{a.programName}</td>
                    <td className="num">{formatCents(a.awardedAmountCents)}</td>
                    <td>
                      {/*
                        "Nothing asked" is not the same as "nothing owed", and
                        it is the Foundation's own omission rather than the
                        grantee's. Said in those words, because a dash here
                        would read as a clean record.
                      */}
                      {a.reportsTotal === 0 ? (
                        <span className="meta">Nothing asked yet</span>
                      ) : a.reportsOverdue > 0 ? (
                        <span className="meta strong" data-overdue="true">
                          {a.reportsOverdue} overdue
                        </span>
                      ) : a.reportsOutstanding > 0 ? (
                        <span className="meta">{a.reportsOutstanding} outstanding</span>
                      ) : (
                        <span className="meta">
                          {a.reportsAccepted} of {a.reportsTotal} accepted
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Applications</h2>
          {data.applications.length > 0 ? (
            <span className="count">{data.applications.length}</span>
          ) : null}
        </div>
        {data.applications.length === 0 ? (
          <p className="empty-reason">
            No applications. Every grant made before Steward existed was imported from a
            spreadsheet and has none, so this is expected for past grantees.
          </p>
        ) : (
          <div className="table-scroll">
            <table>
              <caption className="sr-only">Applications from this organization</caption>
              <thead>
                <tr>
                  <th scope="col">Submitted</th>
                  <th scope="col">Project</th>
                  <th scope="col">Cycle</th>
                  <th scope="col">Status</th>
                  <th scope="col">Requested</th>
                </tr>
              </thead>
              <tbody>
                {data.applications.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <button
                        type="button"
                        className="rowlink"
                        aria-label={`Open the application ${a.projectTitle ?? day(a.submittedAt)}`}
                        onClick={() => onNavigate(`/applications/${a.id}`)}
                      >
                        {day(a.submittedAt)}
                      </button>
                    </td>
                    <td>{a.projectTitle ?? '—'}</td>
                    <td>{a.cycleName ?? '—'}</td>
                    <td>
                      <span className={`badge badge-${a.status}`}>{a.status}</span>
                    </td>
                    <td className="num">
                      {a.requestedAmountCents === null ? '—' : formatCents(a.requestedAmountCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <SignInsPanel
        organizationId={data.id}
        accounts={data.signIns}
        contacts={data.contacts}
        onChanged={() => setReloadKey((k) => k + 1)}
      />
    </>
  );
}

/*
 * WHO CAN SIGN IN, AND FIXING A WRONG ADDRESS (2026-12).
 *
 * Accounts, not contacts: an approved claim makes an account with no contact
 * row, and a bounced report email is about the account's address. Changing
 * one used to mean asking Adam to edit the database, which left the team
 * nowhere to go when To do said "Our email did not reach them".
 */
function SignInsPanel({
  organizationId,
  accounts,
  contacts,
  onChanged,
}: {
  organizationId: string;
  accounts: SignInAccount[];
  contacts: OrganizationContact[];
  onChanged: () => void;
}): ReactElement {
  /*
   * ONE LIST OF PEOPLE, NOT TWO (2026-12).
   *
   * "People" (contacts) and "Who can sign in" (accounts) sat one above the
   * other and mostly listed the same address twice -- with the address in
   * the Name column, because the server falls back to the email when no name
   * was recorded. Now each sign-in shows the person's name and job title when
   * a contact with that address exists, and contacts who cannot sign in are
   * listed once, underneath, as people on file.
   */
  const byEmail = new Map(contacts.map((c) => [c.email.toLowerCase(), c]));
  const realName = (c: OrganizationContact | undefined): string | null =>
    c && c.name.trim() !== '' && c.name.toLowerCase() !== c.email.toLowerCase() ? c.name : null;
  const accountEmails = new Set(accounts.map((a) => a.email.toLowerCase()));
  const onFileOnly = contacts.filter((c) => !accountEmails.has(c.email.toLowerCase()));
  const [done, setDone] = useState<string | null>(null);
  return (
    <section className="panel" id="sign-ins" aria-labelledby="sign-ins-heading">
      <div className="panel-head">
        <h2 id="sign-ins-heading">Who can sign in</h2>
        {accounts.length > 0 ? <span className="count">{accounts.length}</span> : null}
      </div>
      <p className="meta">
        These addresses get sign-in links and report emails. If one is wrong or bounces, change it
        here. The old address stops working straight away; nothing is emailed to either address.
      </p>
      {done ? (
        <p className="meta strong" role="status">
          {done}
        </p>
      ) : null}
      {accounts.length === 0 ? (
        <p className="empty-reason">
          Nobody can sign in for this organization yet, so no report email can reach them.
        </p>
      ) : (
        <ul className="signin-list">
          {accounts.map((a) => (
            <SignInRow
              key={a.userId}
              organizationId={organizationId}
              account={a}
              name={realName(byEmail.get(a.email.toLowerCase()))}
              jobTitle={byEmail.get(a.email.toLowerCase())?.jobTitle ?? null}
              onChanged={(msg) => {
                setDone(msg);
                onChanged();
              }}
            />
          ))}
        </ul>
      )}
      {onFileOnly.length > 0 ? (
        <>
          <h3 className="after-facts">Also on file, cannot sign in</h3>
          <ul className="signin-list">
            {onFileOnly.map((c) => (
              <li key={c.email} className="signin-row">
                <div className="signin-who">
                  {realName(c) ? <span className="signin-name">{realName(c)}</span> : null}
                  {c.jobTitle ? <span className="meta">{c.jobTitle}</span> : null}
                  <span className="signin-email">{c.email}</span>
                </div>
                {c.isPrimary ? <span className="badge">Primary contact</span> : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

function SignInRow({
  organizationId,
  account,
  name,
  jobTitle,
  onChanged,
}: {
  organizationId: string;
  account: SignInAccount;
  name: string | null;
  jobTitle: string | null;
  onChanged: (message: string) => void;
}): ReactElement {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const inputId = `new-email-${account.userId}`;

  const save = async () => {
    const next = value.trim().toLowerCase();
    if (!next) {
      setProblem('Enter the new address.');
      return;
    }
    const ok = window.confirm(
      `Change the sign-in address from ${account.email} to ${next}?\n\n` +
        `${account.email} stops working immediately, and anyone signed in with it is signed out. ` +
        'Nothing is emailed. Tell them yourself, or send them a report email from Reports.',
    );
    if (!ok) return;
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.changeSignInEmail(organizationId, account.userId, next);
      setEditing(false);
      setValue('');
      onChanged(`Changed. ${r.account.email} is now the sign-in address; ${account.email} no longer works.`);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="signin-row">
      <div className="signin-who">
        {name ? <span className="signin-name">{name}</span> : null}
        {jobTitle ? <span className="meta">{jobTitle}</span> : null}
        <span className="signin-email">{account.email}</span>
        <span className="meta">
          {account.lastLoginAt ? `Last signed in ${day(account.lastLoginAt)}` : 'Never signed in'}
        </span>
      </div>
      {editing ? (
        <div className="signin-edit">
          <label htmlFor={inputId}>New sign-in email</label>
          <input
            id={inputId}
            type="email"
            autoComplete="off"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${inputId}-problem` : undefined}
          />
          {problem ? (
            <p id={`${inputId}-problem`} className="meta strong" role="alert" data-overdue="true">
              {problem}
            </p>
          ) : null}
          <p className="actions-inline">
            <button type="button" className="btn small" disabled={busy} onClick={() => void save()}>
              {busy ? 'Saving…' : 'Save new address'}
            </button>{' '}
            <button
              type="button"
              className="btn small secondary"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setProblem(null);
                setValue('');
              }}
            >
              Cancel
            </button>
          </p>
        </div>
      ) : (
        <button
          type="button"
          className="btn small secondary"
          onClick={() => setEditing(true)}
          aria-label={`Change sign-in email for ${account.email}`}
        >
          Change sign-in email
        </button>
      )}
    </li>
  );
}
