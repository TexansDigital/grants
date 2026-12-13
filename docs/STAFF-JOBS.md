# Staff jobs — where each one starts

Written 2026-12 after the third time the Foundation team could not find where
to do something. The pattern was always the same: the app is laid out by
*data* (grants, organizations, programs), and people arrive with a *job*
("the grantees need emailing"). This file lists the jobs. Each has one
start point, and the journey test (`scripts/e2e-journeys.mjs`) walks the
reporting jobs from **To do** using clicks only, so a job whose start point
moves, or whose link stops arriving, fails a test rather than a person.

**The rule this file enforces:** every job either appears on **To do** when it
needs doing, or has a fixed place in the calendar below and one named start
point. A job that is neither is a job nobody will find.

Labels are the ones on screen. If a label here disagrees with the screen, the
screen is right and this file is a bug.

---

## Jobs that come to you on To do

These show up on **To do** when they need doing. Press the button on the row.

| Job | To do shows | Button | Lands on | Done when |
|---|---|---|---|---|
| Publish the report form | **Form** — "Report form version N is built and not yet published" | Open the form | Programs, that program's **Collecting grant reports** checklist | The row goes; the checklist ticks **Read and publish the form** |
| Fix a form nobody can file | **Form** — "N reports cannot be filed until a report form is published" | Open the form | The same checklist | The row goes |
| Email grantees about their report | **Email** — "N grantees are due an email about their report today" | Preview the emails | Grants → Reports, **Email grantees** | You pressed **Send N now**; the row goes for today |
| Fix an address our email could not reach | **Not delivered** — "Our email did not reach them" | Check the address | The organization, **Who can sign in** | You pressed **Change sign-in email** and saved; the row goes |
| Read a filed report | **Filed** | Read report | Grants → Reports, that report open | **Accept this report**, or **Send back with these notes** |
| Chase a late report | **Overdue** | Open report | That report | It is filed, or you used **Change the due date** |
| Connect a past grantee | **Claim** | Review claim | Organizations → past-grantee claims | **Connect**, or decline |
| Keep or release stored files | **Keeping** | Review retention | Retention | Decided |

**Nothing on To do** means none of the above is waiting. It does not mean the
calendar jobs below are done.

---

## Jobs that come from the calendar

These do not appear on To do, because nothing in the data says they are due
until somebody decides they are.

### Start a report round (once a year, per program)

- **Trigger:** the Foundation decides it is time to ask last year's grantees
  how it went. For 2025 Inspire Change, that is now.
- **Start:** **Grants → Reports** (`/reporting`) → **Start a report round**.
  The program's **Collecting grant reports** checklist on Programs links to the
  same place (**Choose grants and a date**).
- **Before it:** the report form is published. If it is not, **To do** says so,
  and the checklist on Programs shows which step is next.
- **Steps:** choose the program (if there is more than one), the award-date
  window, what grantees will see it called, and the due date → **Show me who
  would be asked** → read the list → **Ask N organizations** → OK.
- **Done when:** the panel says "N update requests created … Nothing has been
  emailed yet." The next day's **To do** carries the **Email** row.

### Open or close an application round

- **Start:** **More ▾ → Programs** (`/configuration`) → the program → its
  application rounds.

---

## Jobs that come from a phone call or an email

| Job | Start | Steps |
|---|---|---|
| A grantee has a new email address | **Organizations** → the organization → **Who can sign in** | **Change sign-in email** → type the new address → **Save new address** → OK. Their old sessions and sign-in links stop working; nothing is emailed. Tell them yourself. |
| A grantee needs more time | **Grants → Reports** → their report | **Change the due date** → new date and a reason → **Move the due date** |
| A grantee says they never got the email | The organization → **Who can sign in** | Read the address back to them. If it is wrong, change it. Then **Grants → Reports → Email grantees** sends to the new one. |

---

## What is not in the app

Said here so nobody goes looking:

- **Whether an email was delivered**, beyond an outright refusal by our email
  provider. Bounces after acceptance, spam folders and ignored mail are
  invisible.
- **Paying a grant.** Payments are recorded here; money moves in finance.
- **Board and league reporting.** **Results** gives the CSV and PDF; a person
  assembles the rest.
