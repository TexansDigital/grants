# Running commands safely, with several projects on one machine

`npm run whoami`

Run it before anything that writes. It is read-only and prints, in order: which
project directory you are in, which Cloudflare account your credentials resolve
to, and **which database the default commands would touch**.

---

## The problem it solves

Wrangler finds an account from whichever credentials are available — an OAuth
login shared across every project on the machine, or a `CLOUDFLARE_API_TOKEN`
sitting in the environment. Nothing in `wrangler d1 execute` tells you which
account answered. So the command that drops a table looks identical whether it
lands on this project's preview database or on something else entirely, and you
find out afterwards.

With several projects open, the realistic mistake is not choosing the wrong
flag. It is being in the wrong directory, or having a token exported in one
terminal tab and not another.

## What it checks

- **The directory and the config.** A `wrangler.toml` that does not declare
  `name = "steward"` means you are somewhere else, whatever the prompt says.
- **`CLOUDFLARE_API_TOKEN`.** If it is set, it silently overrides your
  logged-in account — and the script cannot tell you whose token it is, so it
  warns rather than reassures.
- **The default bindings**, resolved from `wrangler.toml` itself: the database
  name, its id, its preview id, and every R2 bucket.
- **That `database_id` and `preview_database_id` match.** If they diverge,
  `--remote` and `--local` reach different databases and one of them is not
  preview. That is the specific way non-negotiable #2 gets broken by accident.
- **That no production id is committed.**
- **That your token carries the D1 scope.** The scopes an OAuth token holds are
  fixed when it is minted, so a token from an older wrangler reports a
  perfectly healthy login and then fails on the first
  `d1 migrations apply --remote` — with a permissions error that reads as
  though the database is missing rather than as though the token is.
  `npx wrangler logout && npx wrangler login` mints a new one.
- **R2 is different, and the script says so rather than warning.** Wrangler's
  OAuth flow does not request an R2 scope at all, so re-authenticating will
  never produce one. Create buckets in the Cloudflare dashboard (R2 → Create
  bucket); the Worker's own R2 bindings do not need the scope, because they
  bind at deploy time from `wrangler.toml`.

## The four targets

| | Flag | Hits |
|---|---|---|
| Local | `--local` | `.wrangler/state` in this directory. Safe, disposable. |
| Preview | `--remote` | The preview database. Shared, invented data. |
| Staging | `--env staging` | `steward-staging`. Holds **real past data**. |
| Production | `--env production` | Refuses to run until a human fills in the ids. |

Production is un-runnable from a clean checkout on purpose: the ids are
placeholders, `npm run check:config` fails if a real one is ever committed, and
a deploy is a deliberate act by a person who filled them in for that one
command.

## Two habits worth having

**Never put `CLOUDFLARE_API_TOKEN` in your shell profile.** Export it in the one
terminal that needs it, for as long as it needs it. A token in `.zshrc` is
active in every tab, for every project, forever.

**Read the database name out loud before pressing enter** on anything
destructive. There is no flag that makes a mistake here reversible: D1's Time
Travel is a 30-day in-place restore, not an undo, and it does not help at all if
you were pointed at the wrong database.

---

## Applying a .sql file to a remote database

`wrangler d1 execute --file --remote` does not work with an OAuth login. It
switches to D1's bulk IMPORT endpoint, which answers
`Authentication error [code: 10000]` however much permission the token carries.

**Against preview**, use the repo's own tool, which sends the same statements
through the inline path in batches:

```
npm run sql:apply -- --file=seeds/community-futures-fund.sql --remote
```

It requires one statement per line, which is what `src/seed/emitSql.ts`
produces, and it refuses a file that is shaped differently rather than
guessing. It has **no production flag and will not get one** — CLAUDE.md's
second non-negotiable is that production is never written to by a script.

**Against production**, which is always a deliberate thing a human runs:

```
npx wrangler d1 execute steward-production --remote --env production --yes --json --command="$(cat scripts/sql/remove-test-data.sql)"
```

Three details, every one of them learned by getting it wrong:

- **A 7403 means retry, not diagnose.** `The given account is not valid or is
  not authorized to access this service [code: 7403]` appears intermittently
  and means nothing about the command. On 2026-10-08 a byte-identical command
  failed and then succeeded on an immediate retry.

  It was briefly believed that `--json` was required, because every failure
  seen until then happened to lack it. That was a correlation across a handful
  of samples, written down as cause, and enforced by a check. Both are gone.
  Use `--json` when you want machine-readable output; it is not a workaround
  for anything.

- **`--command=`, with the equals sign.** Every .sql file here opens with a
  `--` comment, and an unbound `--command "$(cat …)"` makes yargs read those
  leading dashes as the next flag: it exits with *"You must provide either
  --command or --file"*, which reads like the flag is missing.
- **No transaction.** The statements run as a batch with no rollback across
  them. A file applied this way has to be safe to re-run — soft-deletes
  filtered on `deleted_at IS NULL`, inserts guarded by `NOT EXISTS` — because
  the recovery from a half-applied run is to run it again.

`npm run check:commands` fails on any invocation in this repository that
combines `--remote` with `--file`, or writes `--command` unbound. Both were
already written down somewhere in this repository before the check existed,
and both were still walked into against production on 2026-10-07.

It briefly also required `--json`, which was wrong — see above.

The check reads commands written on a line, joining `\` continuations. It
**cannot** see a command assembled as an argv array, which is how
`scripts/apply-sql.mjs` builds its own call — that one carries `--json` by
hand, with a comment saying why.

## Deploying

```
npm run deploy:production
```

**It builds the web app first, and that is the whole reason it exists.**
`wrangler deploy` uploads whatever is already in `./public`; it does not build.
Deploy straight after a `git pull` and you ship the new Worker with the *old*
interface — an API that has the feature and a page with no button for it, which
reads as "the deploy did nothing". The tell is wrangler printing
*"No updated asset files to upload"* on a deploy meant to change the screen.

`npm run deploy:staging` is the same for staging. `npm run check:commands`
fails on a bare `wrangler deploy --env production|staging` anywhere in the
repository that does not build first.

The proxy in `integrations/houstontexans-proxy` is a separate Worker with no web
app, and deploys with a bare `npx wrangler deploy` from its own directory. It is
exempt by having no `--env`, not by an exception.

## Applying a migration to production

**Try wrangler's own command first.** It handles the ledger itself, which is
the part that matters.

```
npm run migrate:production:native
```

It failed once with a 7403 on 2026-10-08 and was declared broken. That was
wrong: 7403 is intermittent, and a retry is the first thing to try — see
*A 7403 means retry* above. It has not been re-attempted since.

`npm run migrate:production` prints the fallback route rather than running
anything:

```
npm run migrate:production
```

The fallback, in short: generate an apply file from the migration, then run it
with `d1 execute`. It exists because migration 0029 had to go in while the
7403 was believed to be permanent, and it is kept because of the property
below, not because the native command is known to be unusable.

```
node scripts/buildMigrationApply.mjs 0029
```

```
npx wrangler d1 execute steward-production --remote --env production --yes --json --command="$(cat scripts/sql/apply-0029.sql)"
```

```
npm run golive
```

**The ledger row is in the same command as the DDL, deliberately.** `0028` was
applied with the DDL alone; no `d1_migrations` row was written, and golive read
27 applied against 28 on disk — the schema and the ledger disagreeing, with
nothing but golive able to tell. Separating the two is the mistake the
generated file exists to make impossible.

Every statement in a generated file is idempotent, because there is no
cross-statement transaction on this path: a half-applied run is fixed by
running it again. The generator **refuses** a migration it cannot make safe to
repeat — a bare `DROP TRIGGER`, an `ALTER TABLE` — and says so rather than
emitting a file that works once.

`npm run check:migration-apply`, in `verify`, regenerates each apply file and
fails if it has drifted from its migration. A copy that silently goes stale
would put the old schema in production while golive reported the ledger
satisfied.

## The self-test: proving an upload reaches R2

**Why this exists.** Whether R2 accepts a presigned PUT cannot be proven from
this repository. The browser harness intercepts the request, so what is tested
is its shape — a PUT carrying no `Content-Type`, which is the rule R2 punishes
with a 403 that does not reproduce in curl. The rest needs real credentials, a
real bucket, and a human. This is that test.

**It runs in its own program.** `community-futures-fund` was written as the
Phase 0 proof that adding a program needs no migration, and it is used here so
that nothing invented ever lands in Inspire Change. Its only cycle is status
`draft`, so it cannot appear on the public open-cycles page — a fabricated
grant programme advertised to nonprofits would be a genuinely bad outcome.

**The metrics in `docs/selftest-metrics.csv` are invented.** They are not the
Foundation's and must never be treated as them. When the real metrics arrive
they go into Inspire Change, which this leaves untouched.

### The sequence

1. **Seed the program.**

   ```
   npm run sql:apply -- --file=seeds/community-futures-fund.sql --remote
   ```

   **Not `wrangler d1 execute --file --remote`.** Wrangler sends a small file
   inline and switches to D1's bulk IMPORT endpoint above a size threshold, and
   that endpoint refuses an OAuth login:

   ```
   ✘ A request to the Cloudflare API (…/d1/database/…/import) failed.
     Authentication error [code: 10000]
   ```

   It is not a missing permission — the same login carries `d1 (write)` and runs
   migrations happily. It is that endpoint. Which is why `seeds/admins.sql` has
   always applied (it is tiny) and a 37 KB seed does not. `sql:apply` sends the
   same statements through the inline path in batches, so nothing new has to be
   minted or looked after.

2. **Load the invented metrics.** Dry run first; it writes nothing.

   ```
   npm run metrics -- --program=community-futures-fund --file=docs/selftest-metrics.csv --preview
   npm run metrics -- --program=community-futures-fund --file=docs/selftest-metrics.csv --preview --apply
   ```

3. **Build and publish the report form.** **More ▾ → Programs** → *Build a report form
   from this program's metrics* → read it → **Publish**.

4. **Import the award.** **More ▾ → Programs** → *Import grants from a spreadsheet* →
   `docs/selftest-award.csv` → Check → Import.

   Its term ran to **31 August 2026**, which is deliberate: a report opens on
   the term end date and is due ninety days later, so this one is open now
   rather than in 2027.

   It reuses the organization and EIN of the earlier `TEST-0001` fixture on
   purpose. **One sign-in belongs to one organization**, and the importer
   refuses a row whose contact email already signs in elsewhere — correctly, and
   this fixture would have tripped over it. Reusing the organization also means
   the portal shows two grants for one grantee, which is the more interesting
   thing to look at anyway.

   If you have not run the `TEST-0001` import, this creates the organization
   instead, and the preview will say so before anything is written.

5. **Create the obligation.** **Grants → Reports** (`/reporting`) → *Advanced: create report schedules from grant dates*.
   Expect one final report, open, due late November 2026.

6. **File it as the grantee.** Sign in at `apply.houstontexansfoundation.org`
   with the address in the CSV, open the report, **attach a file**, and send it.

7. **Confirm the object exists.** Cloudflare → R2 → `steward-preview-files`.
   There should be one object under `org/<organization id>/`.

   That last step is the whole point. Everything before it has been proven in a
   browser against a local database; only this proves R2 accepted the upload.

### If the upload fails

A `403` in the browser console is almost always one of the two documented
traps: a `Content-Type` sent by the browser, or a CORS rule that does not
admit the origin. `config/r2-cors.json` holds the rules, and
`DECISIONS.md` §31 holds the third trap, which was the page's own
Content-Security-Policy refusing the request before it was ever made.

### Afterwards

The fixture is invented data in a program nothing else uses. Leave it or
soft-delete it; nothing in Inspire Change depends on it either way.
