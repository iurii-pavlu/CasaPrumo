# ADR 0011 — Row-level access: repository filter and Postgres RLS

Status: accepted · 15/12/2026 · task B-11

## Context

BACKEND invariant 6: installers only see rows where they are the installer; contractors only their campaigns' aggregates; enforced in the repository layer **and** in Postgres RLS policies. After B-10 every page and handler checks the role matrix (ADR 0010), but a role allowed into a module saw every row of it, and the database itself did not care who was asking. The acceptance test of BACKEND §13 is "an installer cannot see another installer's job". ADR 0010 also left the contractor's work area (ads / content) without a column, so a signed-in contractor did not see Social.

## Decision

**Who is asking travels with the transaction.** `src/server/access/rows.ts` has `RowScope` (`{ role, personId }`, or `systemScope` for the worker, webhooks and seeds) and `setRowScope(tx, scope)`, which runs `set_config('casaprumo.scope_role', …, true)` and `set_config('casaprumo.scope_user', …, true)`. Both settings are transaction-local, so a pooled connection forgets them at COMMIT or ROLLBACK and never carries one person's scope into the next request (integration test). `withRowScope(db, scope, fn)` wraps a read in a transaction (a savepoint inside an open one). `repositories()` builds the scope from the signed-in person (`requestRowScope`, 401 without one); exports take it from the caller's actor; quote pricing and drafts (B-15) from the acting person.

**Repository filter (first line).** `dbRepositories(db, scope)` refuses sections a limited role has no business in, whatever the matrix says (`AccessDenied` 403): an installer reads only Jobs, a contractor only Goals and Social. Inside a section the rows follow the scope: Jobs keeps the installer's own jobs; Goals keeps own tasks for everyone but the owner (docs/03_screens.md §8), the sprint objectives stay shared; Social gives a contractor own posts only, the media used in them without labels, no accounts and no follower numbers (`scopeSocialData`, until Social has tables in Phase C/D5).

**Postgres RLS (second line).** Migration `0013_row_level_security.sql` turns RLS on for 24 tables, one policy each, `FOR ALL TO casaprumo_app` with the same `USING` and `WITH CHECK`, so the app role can neither read nor write a row outside its scope. Helper functions `app_scope_role()`, `app_scope_user()` and `app_scope_in(…)` read the settings. Role sets: staff (owner, manager, accountant, system) see the sales and order tables; the books (ledger, unmatched Pix, partner commissions, pay models, payouts, accruals) are owner, accountant and system; the message tables (follow-ups, message queue, review requests) are owner, manager and system; tasks are the owner's and system's in full, every other known role own tasks. An installer sees own `jobs`, the `orders` they are on (`order_installers`), those orders' clients, Pix charges, payments and review requests, own `order_installers`, tool assignments, stock movements, pay models, payouts and accruals. A contractor sees own tasks and nothing else in these tables.

**Fail closed.** No scope, an empty person or an unknown role name matches no policy, so the app role sees nothing (integration tests). The owner login that runs migrations owns the tables and is not limited (no `FORCE ROW LEVEL SECURITY`): the worker (`npm run worker`, `DATABASE_URL`), migrations and the seed keep working as before. `assertAppRole` already refuses an app login with `BYPASSRLS`.

**Checks that add up rows run as the owner.** Triggers that check sums across rows must see every row, also those RLS hides from the session: `order_installers_check_shares()` is now `SECURITY DEFINER` with a fixed `search_path`, like the money check of migration 0006.

**Contractor work.** Migration `0012_contractor_work.sql` adds `users.contractor_work` (`contractor_work[]`, `ads` / `content`, empty for every other role by a check constraint). The page gate refuses Social to a contractor without `content`; the seed copies the demo work areas. Editing it is Settings (B-12).

## Consequences

- The manager no longer reads the books (ledger, payouts, pay models, commissions). Partners → "received" shows nothing for a manager with real data; B-42 can add a narrow per-partner sum the manager may read.
- The installer phone app (`/m`) still reads the demo set in the browser until B-21a, so the acceptance test of BACKEND §13 is an integration test on PostgreSQL (`tests/integration/access/row-level-security.test.ts`) and a repository test, not a Playwright screen test; B-21a adds the screen test when `/m` reads the server.
- Every new table with personal or money rows needs a policy in its migration; the integration test lists the tables with RLS and fails when the list changes without it.

## Not in B-11

- AI agent (Phase E, B-41a): its views must be `security_invoker` and its `run_sql_readonly` must run under the requester's scope and refuse `set_config` and `SET` (a `SELECT` can change the scope settings).
- `files` (photos, documents) gets its policy with B-21b; `metric_events` and objectives stay without RLS (no personal rows; staff-only modules).
- Margin and other owner-only fields inside a module: B-19. Partner terms: B-42.
- Contractor campaigns: Marketing has no tables yet (Phase C1); the contractor panel keeps its demo campaigns until then.
