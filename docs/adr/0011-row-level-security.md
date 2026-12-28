# ADR 0011 — Row-level access: repository filter and Postgres RLS

Status: accepted · 15/12/2026 · task B-11 · amended 27/12/2026 (C-05: OKR tables; C-15: contractors' campaigns)

## Context

BACKEND invariant 6: installers only see rows where they are the installer; contractors only their campaigns' aggregates; enforced in the repository layer **and** in Postgres RLS policies. After B-10 every page and handler checks the role matrix (ADR 0010), but a role allowed into a module saw every row of it, and the database itself did not care who was asking. The acceptance test of BACKEND §13 is "an installer cannot see another installer's job". ADR 0010 also left the contractor's work area (ads / content) without a column, so a signed-in contractor did not see Social.

## Decision

**Who is asking travels with the transaction.** `src/server/access/rows.ts` has `RowScope` (`{ role, personId }`, or `systemScope` for the worker, webhooks and seeds) and `setRowScope(tx, scope)`, which runs `set_config('casaprumo.scope_role', …, true)` and `set_config('casaprumo.scope_user', …, true)`. Both settings are transaction-local, so a pooled connection forgets them at COMMIT or ROLLBACK and never carries one person's scope into the next request (integration test). `withRowScope(db, scope, fn)` wraps a read in a transaction (a savepoint inside an open one). `repositories()` builds the scope from the signed-in person (`requestRowScope`, 401 without one); exports take it from the caller's actor; quote pricing and drafts (B-15) from the acting person.

**Repository filter (first line).** `dbRepositories(db, scope)` refuses sections a limited role has no business in, whatever the matrix says (`AccessDenied` 403): an installer reads only Jobs, a contractor only Goals and Social. Inside a section the rows follow the scope: Jobs keeps the installer's own jobs; Goals keeps own tasks for everyone but the owner (docs/03_screens.md §8), the sprint objectives stay shared; Social gives a contractor own posts only, the media used in them without labels, no accounts and no follower numbers (`scopeSocialData`, until Social has tables in Phase C/D5).

**Postgres RLS (second line).** Migration `0013_row_level_security.sql` turns RLS on for 24 tables. Each has a read policy (`FOR SELECT`) and a write policy (`FOR ALL`, same `USING` and `WITH CHECK`) whose roles are a subset of the readers, so a write policy never widens what a role sees, and no role can write itself into rows it may not read. Helper functions `app_scope_role()`, `app_scope_user()` and `app_scope_in(…)` read the settings. Readers: staff (owner, manager, accountant, system) read the sales and order tables; the books (ledger, unmatched Pix, partner commissions, pay models, payouts, accruals) are read by owner, accountant and system; the message tables (follow-ups, message queue, review requests) by owner, manager and system. Writers: sales and order tables (clients, leads, partners, orders, order installers, jobs, quotes, quote lines, Pix charges, cases, reviews) owner, manager and system; payments, the books, payroll, tools and stock owner and system; message tables owner, manager and system. The accountant only reads (PLANNER_DEV §4). An installer reads own `jobs`, the `orders` they are on (`order_installers`), those orders' clients, Pix charges, payments and review requests, own `order_installers`, tool assignments, stock movements, pay models, payouts and accruals, and **writes nothing directly**: Start, Finish and the checklist from the phone (B-21a), a Pix QR, a review request or stock used go through a server service that checks the person, sets times from the server clock and writes as `system`, so an installer cannot backdate a start or move a job. Tasks: the owner and system read and write every task; every other known role reads own tasks; the manager and a contractor change and add own tasks; the accountant and an installer only read them. A contractor reads own tasks and nothing else in these tables.

**Fail closed.** No scope, an empty person or an unknown role name matches no policy, so the app role sees nothing (integration tests). The owner login that runs migrations owns the tables and is not limited (no `FORCE ROW LEVEL SECURITY`): the worker (`npm run worker`, `DATABASE_URL`), migrations and the seed keep working as before. `assertAppRole` already refuses an app login with `BYPASSRLS`.

**Checks that add up rows run as the owner.** Triggers that check sums across rows must see every row, also those RLS hides from the session: `order_installers_check_shares()` is now `SECURITY DEFINER` with a fixed `search_path` (its error no longer gives the other installers' total), and so are the two trigger functions of the money check of migration 0006. `order_payment_state_check(uuid)` itself is no longer callable by the app (`REVOKE EXECUTE … FROM PUBLIC`): it locks the order and reads every payment, so only its triggers may call it.

**No standing scope.** `assertAppRole` refuses an app login whose sessions start with a scope already set (a connection option or `ALTER ROLE … SET`), which would turn "no scope, no rows" into a standing scope.

**Contractor work.** Migration `0012_contractor_work.sql` adds `users.contractor_work` (`contractor_work[]`, `ads` / `content`, empty for every other role by a check constraint). The page gate refuses Social to a contractor without `content`; the seed copies the demo work areas. Editing it is Settings (B-12).

## Consequences

- The manager no longer reads the books (ledger, payouts, pay models, commissions). Partners → "received" shows nothing for a manager with real data; B-42 can add a narrow per-partner sum the manager may read.
- The installer phone app (`/m`) still reads the demo set in the browser until B-21a, so the acceptance test of BACKEND §13 is an integration test on PostgreSQL (`tests/integration/access/row-level-security.test.ts`) and a repository test, not a Playwright screen test; B-21a adds the screen test when `/m` reads the server.
- Every new table with personal or money rows needs a policy in its migration; the integration test lists the tables with RLS and fails when the list changes without it.

## Not in B-11

- AI agent (Phase E, B-41a): its views must be `security_invoker` and its `run_sql_readonly` must run under the requester's scope and refuse `set_config` and `SET` (a `SELECT` can change the scope settings).
- Contractor campaign figures (BACKEND §11.1 `v_leads`, `v_orders`: "contractor own campaigns, aggregated"): a contractor reads no lead, order or quote row, so a `security_invoker` view returns nothing for them. Phase C1 (campaign tables) and B-41a must give them through `SECURITY DEFINER` aggregate functions keyed by the campaign's contractor, returning sums only.
- Partner commissions for the manager (§11.1 `v_partners`: commission due without contract terms): the manager reads no book table now; B-42 adds a narrow read (a definer function or view) without the terms.
- `audit_events` has no RLS yet: the journal screen is owner-only by the matrix, and every writer appends (and reads the previous hash) under different scopes. B-39 (journal) adds an owner-only read policy with an insert policy for every writer.
- `files` (photos, documents) gets its policy with B-21b. The OKR tables have it since C-05, `metric_events` since C-15 (both below).
- Margin and other owner-only fields inside a module: B-19. Partner terms: B-42.
- C-21 (migration `0053_ai_visibility`): `ai_visibility_prompts` and `ai_visibility_runs` are read by owner, manager and system. The questions are written by owner and system (Settings), the recorded answers by owner, manager and system. The app role may delete neither, and of an answer it may change `deleted_at` only.
- `bot_conversations` and `bot_step_events` (C-09, migration `0050_instagram_bot`): owner, manager and `system` read, only the `system` writes (the bot's webhook); nobody deletes.
- `order_photo_consents` (C-03, migration `0049_photo_consent`): owner, manager and `system` read and write, the owner and a manager only rows recorded in their own name; an installer reads the answers of the orders they are on and answers from the phone through the server service; nobody deletes.
- `measurement_sets` and `measurements` (C-06, migration `0048_measurements`): owner, manager and `system` read and write; an installer reads the sets of the orders they are on, helpers included (as B1c shows them the visit), and writes only through the server service, as Start and Finish; the accountant and a contractor see none (they show the inside of a client's home and neither works with it); the app role has no DELETE.
- Contractor campaigns: `campaigns` exists since C-01, `ad_spend_daily` and `ad_csv_columns` since C-04, with policies for owner, manager and system; the contractor's own rows came with C-15 (below).

## Amendment, C-05: the OKR tables (27/12/2026)

B-11 left the objectives without RLS, so only the services stopped a manager or a contractor from changing a sprint, a key result or a check-in (B-28, B-51b). Migration `0051_okr_row_security.sql` gives `sprints`, `objectives`, `key_results` and `checkins` a read policy and write policies:

- **Read:** every role that may open Goals (owner, manager, contractor) and `system`; the objectives stay shared between them. `sprints` also the accountant, because the Finance calendar shows the current sprint's days. An installer opens neither and reads none.
- **Write:** `system`, and the owner, who must be an active owner in `users` (`app_scope_is_owner()`, migration 0034), as the services check. A check-in is never changed or deleted by the app: there is no policy for it, and migration 0008 took the right away.
- **One policy per command** (`_insert`, `_update`, `_delete`), not the `FOR ALL` write policy of 0013: PostgreSQL weighs a `FOR ALL` policy on reads too, and `app_scope_is_owner()` reads `users`, which an agent's role may not, so an agent's query on `v_okr_progress` would end in «permission denied». With separate policies a read meets the read policy only.
- **Background jobs:** a job that reads or writes goals sets `systemScope` first (`setRowScope`), as the morning digest does. Without it the job gets no error: it sees no goals and reports none.
- `v_tasks` names a task's key result only to the roles that read key results: for an installer or an accountant `kr_ru` is empty.

## Amendment, C-15: what an ads contractor reads (28/12/2026)

Migration `0054_contractor_campaigns.sql`:

- **`campaigns` and `ad_spend_daily`:** the read policies let a contractor see the campaigns whose `contractor_id` is theirs, and those campaigns' days of spend. The write policies are unchanged: a contractor changes neither. `ad_csv_columns` stays closed.
- **`metric_events` has RLS now.** B-11 and the Phase C plan (§5.3) left it without, because it holds no personal rows. But every event carries its campaign's code and a paid one its amount, so under a contractor's scope the database would have counted another contractor's leads or the company's revenue. The policies refuse contractors only (`app_scope_role() IS DISTINCT FROM 'contractor'`), so every writer, also one that names nobody, works as before. Goals shows a contractor the company's funnel totals of the sprint, as before: they come from `app_funnel_counts()`, a `SECURITY DEFINER` function that returns counts per step and is not callable by the agents' roles.
- **Results as sums.** A contractor reads no lead, order or event, so `reporting.contractor_campaign_results()` adds them up (`SECURITY DEFINER`, as «Not in B-11» foresaw). It takes no argument: the campaigns are chosen under the requester's scope. To keep one attribution it then reads `v_channel_performance` with `casaprumo.scope_role` set to `system` and puts the requester's role back before returning; the setting is local, so a failed transaction or savepoint undoes it as well. The function belongs to `casaprumo_reporting`, a member of the app role, and not to the tables' owner.
- **Why not `v_channel_performance` for contractors:** under their scope it would show spend without results, and a view that filters by itself would be a second rule to keep in step.
- **Unchanged gap:** `audit_events` still has no RLS (B-39), so the app's login could read the journal under any scope; only the owner's page reads it.
