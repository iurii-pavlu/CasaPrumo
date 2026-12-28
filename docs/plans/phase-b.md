# Phase B — execution plan

> **Кратко (RU).** План фазы B: порядок задач B-01…B-40 из `06_roadmap.md`, разбитый на волны по 3 параллельных треда без конфликтов, плюс слой данных ИИ-агента и три новые задачи, которых нет в роадмапе (комиссии партнёров, агент обновлений, мониторинг сервера). В конце фазы — полная инструкция по установке на сервер и привязке домена (на английском и русском), её репетиция на чистой машине в CI и сквозная проверка всего пути денег до запуска (B-45…B-47). Задачи больше одного дня разбиты на a/b. Задачи про деньги, вход, права, Pix, вебхуки и бэкапы помечены 🔍 (отдельный тред сверяет PR с `BACKEND.md`). В конце — решения владельца с вариантами и ценами (сервер, домен, хранилище бэкапов, почта, Banco Inter). Фаза B стартует только после согласия владельца с этим планом.

Status: **approved by the owner on 15/12/2026** (plan and recommendations 1–6). B-42…B-44 and the dependency list are now in `docs/06_roadmap.md`. B-45…B-47 (install runbook, its rehearsal on a clean machine, money-path review) added the same day at the owner's request, §4.8.

**Stubs (owner, 15/12/2026):** no company domain and no Banco Inter PJ account yet. Pix stays on the Inter mock, the public address comes from configuration (`APP_BASE_URL`), e-mail on the SMTP mock; B-25b, B-38b and the real-Pix part of the gate wait until the owner has them, then they are connected and tested.

Sources: `docs/06_roadmap.md` §4 (tasks and gate), `docs/BACKEND.md` (binding spec), `docs/PLANNER_DEV.md`, review notes from Phase A PRs (A-24b, A-27, A-28b, A-30, A-31, A-33, A-34a, A-35), `docs/acceptance/phase-a.md` §6.

---

## 1. Rules for Phase B work

- Same workflow as Phase A: one task = one thread = one branch = one small PR, Conventional Commits, CI green (typecheck, lint, unit, Playwright smoke), `CHANGELOG.md` and docs in the same PR, squash-merge.
- At most **3 tasks in parallel**, and never two tasks that edit the same folder. The waves below respect this.
- 🔍 = after CI is green, a separate review thread checks the PR against `docs/BACKEND.md` before merge (money, auth, permissions, Pix, webhooks, payroll, taxes, backups, security).
- ⏸ = needs the owner first (purchase, real credentials, hosting).
- **Migrations:** Drizzle, forward-only. Two schema PRs may run in parallel; the one merged second rebases on `main` and regenerates its migration. A merged migration is never edited.
- **Integration tests** run against PostgreSQL as a GitHub Actions service container (no new test dependency).
- **Phase A screens stay the contract:** B-06 swaps demo selectors for repositories behind the same view-model interfaces; Phase A e2e must stay green.
- Everything runs locally (Docker Compose) until B-38; adapters (Inter, Telegram, SMTP, S3) run on mocks until credentials exist.
- No staging environment (roadmap R9): local + one production VPS. The Vercel preview was only for the Phase A phone test and is not part of Phase B.

## 2. Tasks in order, by wave

Splits marked **(split)** are new: the roadmap task is bigger than one day. **(new)** tasks are not in the roadmap yet; B-42…B-44 were added to the roadmap after the owner's approval (15/12/2026). B-41a/b (agent data layer) were added to the roadmap on 15/12/2026 (PR #47).

| Wave | Task | Title | Delivers |
|---|---|---|---|
| 1 | B-01 | Docker Compose for dev | PostgreSQL + S3 file storage (SeaweedFS, ADR 0004) in Docker, `.env.example`, `npm run db:up` / `db:down` cross-platform, README section for Windows Docker Desktop |
| 2 | B-02 | Drizzle + core schema part 1 | Migrations pipeline (up on a clean DB in CI); users, roles/permissions, cities, stages, settings, files, `audit_events`; also `job_runs`, `backup_runs` and the DB role grants (app role: INSERT/SELECT only on `audit_events`), so B-03 and B-07 need no migration of their own |
| 3 | B-03 🔍 | Audit journal service | Append-only journal with hash chain, masking, `withAudit()` same-transaction helper, nightly chain check; integration tests (BACKEND §8) |
| 3 | B-04 | Schema part 2 | clients, leads, partners, services, price_steps, quotes, quote_items, orders, order_installers, jobs; seed loads the Phase A demo set |
| 3 | B-07 | Background jobs | pg-boss worker process, `job_runs` logging, retries, America/Sao_Paulo schedules, sample job |
| 4 | B-05a 🔍 (split) | Schema part 3a: money | payments, pix_charges, unmatched_payments, ledger_entries, pay_models, payouts, partner commissions (all `amount_cents`) |
| 4 | B-05b (split) | Schema part 3b: the rest | follow_ups, review_requests, cases, reviews, message_templates/queue, metric_events, tasks, objectives, key_results, checkins, inventory_items, stock_movements, tool_assignments; test inserts a full order lifecycle |
| 4 | B-08 🔍 | Real sign-in | ADR (Better Auth preferred, R6), argon2id, sessions 12 h idle / 30 d max, login + reset wired, rate limit 5/min/IP, `login` / `login_failed` audit |
| 5 | B-06a (split) | Repositories: Orders, Clients, Quotes, Jobs | Demo selectors replaced by DB repositories for these sections; every export goes through one export service that writes an `export` audit event |
| 5 | B-09 🔍 | 2FA (Google Authenticator) for **all** roles | TOTP enrolment at first sign-in, backup codes, attempt limit, devices list, remote sign-out, sign-out of all devices on password change, owner resets a person's 2FA with audit, written owner-lost-phone procedure, "new device" audit + notification hook. Two PRs: **B-09a** (code at every sign-in, enrolment, backup codes, limits, reset service + console command, `docs/RUNBOOK_2FA.md`, ADR 0012) and **B-09b** after B-06c's Settings screens: **B-09b-1** (own devices list, remote sign-out, password change with sign-out everywhere, new-device journal + Telegram notice to the owner) the owner's reset button and staff devices move to **B-12** (coordinator 16/12/2026), built on the real users table |
| 5 | B-10 🔍 | Permissions on the server | `role_permissions` checked on every route and action; manager rights as PLANNER_DEV §4 (A-28b); public routes only `/login`, `/login/2fa`, `/reset`, `/offline`, `/sw.js`, icons; demo role switcher removed outside demo mode |
| 6 | B-06b (split) | Repositories: Finance, Goals, Team, Partners | Same swap; Phase A e2e stays green |
| 6 | B-06c (split) | Repositories: Marketing, Metrics, Social, Mailing, Reports, Settings | Same swap; no screen changes |
| 6 | B-12 🔍 | Users & permissions wired | Invite (SMTP via mock until the mailbox exists), deactivate = access lost at once, matrix edits with audit. From B-09b: on a person's row in Settings → Users, the owner's «Сбросить 2FA» button (confirm dialog, calls the existing `resetTwoFactor(db, context, userId, "owner")`: clears the authenticator and backup codes, signs the person out everywhere, journals `two_factor_reset`; never on the owner's own row) and that person's devices with «Выйти» on one or all (owner only, journalled `session_ended`, reuse `src/server/auth/account.ts`); the 2FA column shows real status. The owner's own lost phone stays a console step on the server, `npm run auth:reset-2fa -- <e-mail>` (`docs/RUNBOOK_2FA.md`), so no one can reset the owner from the panel; update RUNBOOK_2FA (EN + RU) to point staff resets at the button |
| 7 | B-11 🔍 | Row-level security | Postgres RLS for installer rows and contractor aggregates + repository guards (own campaigns, own posts, A-34a/b); e2e: an installer cannot see another installer's job |
| 7 | B-13 (split) | Lead intake service | Manual form, campaign-code parsing, phone dedupe, audit, "new lead" event |
| 7 | B-13a | Lead intake: server | `intakeLead`: form rules shared with the screen, campaign code, client found by phone (unique key), consent kept, lead + order, journal without personal data, integration tests |
| 7 | B-13b | Lead intake: screen | «+ Новая заявка» saves through a server action with the database, field errors from the server, Playwright; the Telegram "new lead" message comes with B-32 and the funnel event with B-34 |
| 7 | B-15 🔍 | Quote engine on the server | Price steps, B2B, modifiers, travel fee, target check, upsells; centavos; reuses A-11 calc tests |
| 8 | B-14 | Pipeline actions on the server | Status moves, refusal reason, audited paid override (invariant 2) |
| 8 | B-16 | Quote PDF | react-pdf, PT-BR, company data, 7-day validity, signed link from the S3 file storage |
| 8 | B-41a 🔍 (split, 21/12/2026) | Agent data layer, part 1 | View registry with role scope, `run_sql_readonly` (one SELECT, registered views only, read-only DB role, RLS) and `query_metrics`; sales and operations views (`v_leads` … `v_stock`, `v_tools`, `v_files`, BACKEND §11.1) |
| 8 | B-41a-1 🔍 | Agent data layer: read path and first views | Schema `reporting`, agent roles per app role, `runSqlReadonly` (one SELECT, read-only, requester's scope and agent role, timeout, row limit, `set_config` kept from agents), registry; `v_leads`, `v_follow_ups`, `v_clients_agg`, `v_orders`, `v_quotes` with seed and role tests |
| 8 | B-41a-2 🔍 | Agent data layer: the other views | `v_price_test` … `v_files` (BACKEND §11.1) with seed and role tests |
| 8 | B-41a-3 🔍 | Agent data layer: `query_metrics` | Metric registry over the views, the Phase B metrics with counts and `n`, role refusal |
| 9 | B-19 🔍 | Margin engine | Live in the quote, snapshot on close, nightly recompute, owner-only. Two PRs: **B-19a** (shared engine, server inputs from pay models, stock and settings, live in the quote for the owner only) and **B-19b** (snapshot on order close, nightly recompute) |
| 9 | B-17 | Send quote to WhatsApp | wa.me link with PT-BR text + PDF link, `quotes.sent_at`, message log |
| 9 | B-21a (split) | Job start / finish wired | Start/finish API, installer screens on real data, min after-photos setting |
| 10 | B-20 | Cases | Complaints and warranty with SLA, overdue flag |
| 10 | B-18 (split) | Follow-ups | +24 h / +72 h in working hours, auto-cancel on reply, "To follow up today" queue |
| 10 | B-18a | Follow-ups: server | Planned on quote send inside the working hours (setting), «Открыть WhatsApp» prepares the chat and marks it sent, «Клиент ответил» and a move out of «Смета отправлена» cancel the pending ones, journal, integration tests |
| 10 | B-18b | Follow-ups: screen | «К дожиму сегодня» buttons call the server with the database, the text from the server, Playwright |
| 10 | B-21b (split) | Photo upload | Upload to the S3 file storage, resize to WebP ≤ 2000 px, EXIF/GPS stripped, 15 MB limit |
| 11 | B-22 🔍 | Banco Inter adapter + mock | Adapter interface, `cob` create, recorded webhook payloads, contract tests |
| 11 | B-27 🔍 | Ledger | Entries with receipts, categories (PLANNER_DEV App. A), P&L wired, totals in centavos |
| 11 | B-30 | Telegram adapter + mock | grammY, write-only token setting, deep-link linking, test message |
| 12 | B-23 🔍 | Pix charge on Finish | txid rule, one active charge per order, QR on the phone (invariant 3) |
| 12 | B-32a (split, 20/12/2026) | Notification queue + dispatch | `notification_rules` / `notification_outbox`, instant / hourly / daily / weekly, quiet hours, urgent, dedupe, retries, journal; Pix messages moved onto the queue; urgent alert to the owner when `audit_chain_check` reports a broken chain |
| 12 | B-32b (split, 20/12/2026) | Notification settings on the database | Settings → Уведомления saves the rules and quiet hours (owner, journalled); backup and new-device alerts moved onto the queue |
| 12 | B-35 | wa.me templates + mailing queue | PT-BR templates with variables, template editing (A-31), consent rule (invariant 5). Split: B-35a queue on the server + consent rule; B-35b template editing |
| 13 | B-24 🔍 | Pix webhook | Validation, idempotency by `e2e_id`, txid matching, paid / partially paid, ledger income, payout accrual, audit |
| 13 | B-27c 🔍 (split) | Order paid outside Pix | The owner records cash or a bank transfer received for an order: a `payments` row, its ledger income, the order's paid state (and payout accrual and margin snapshot as on a Pix payment), and the order's open Pix charge closed so the old QR cannot be paid twice; audit. After B-27b; shares the payment path with B-24 |
| 13 | B-27c-a 🔍 | Order paid outside Pix: server | `PixProvider.cancelCharge` (Inter `PATCH /cob`, mock), service `recordManualPayment`, integration tests |
| 13 | B-27c-b | Order paid outside Pix: screen | «Оплата получена» on the order card for the owner (method, amount, day, note), server action, Playwright |
| 13 | B-41b 🔍 | Agent data layer, part 2 (money views and the margin and profit metrics, 21/12/2026) | Money and owner-only views (`v_payments`, `v_unmatched_payments`, `v_expenses`, `v_pnl`, `v_payroll`, `v_audit`, `v_backups`) and money metrics; totals match the ledger and P&L |
| 14 | B-25a 🔍 (split) | Reconcile (mock) | Reconcile job every 15 min books missed webhooks; the mock bank shared as files by app and worker, `npm run pix:pay` (the client pays) and the full mocked run with a lost webhook |
| 14 | B-25c 🔍 (split, 20/12/2026) | Unmatched inbox on the server | Matching an unmatched Pix to an order from Finance → «Pix без заказа» updates the same income record (A-24b), moves the order (partly) paid with its accrual, journalled; Pix tab wired with the database |
| 14 | B-26 (split, 21/12/2026) | Review request | Queued +2 h after payment, "Pedir avaliação", asked/received feeds the KR |
| 14 | B-26a 🔍 | Review request: server | Setting `reviews.request` (delay, Google review link), request planned when an order turns paid (`onOrderPaid`), job `review_request_dispatch`, `openReviewRequest` / `markReviewReceived` / `saveReviewRules`, integration tests |
| 14 | B-26b | Review request: screens | «Pedir avaliação» on the installer's paid screen and the owner's job card, «Отзыв получен» with stars, the delay and link in Settings → Компания, Playwright job → Pix (mocked) → paid → review request |
| 14 | B-42 🔍 (new) | Partner commissions | Commission accrued on a paid order, payout, audit on partner terms, server-side checks (A-30) |
| 14 | B-42a 🔍 | Partner commissions: server | Accrual on a paid order, payout with one ledger expense, cancel with a reason, owner-only terms with journal (app + database trigger), migration 0026, integration tests |
| 14 | B-42b 🔍 | Partner commissions: screens | Partner card: commissions accrued and paid, «Выплатить», cancel and undo a payout; «+ Партнёр» and terms editing saved on the server |
| 14 | B-42c 🔍 | Partners: status and clients | The owner changes a partner's status (prospect, active, paused) and links a client to a partner or unlinks it, on the server with a journal entry each (which partner a client came from decides the commission), app + database trigger (migration 0027); B-42 is done when this and B-42d land |
| 14 | B-42d 🔍 | Partner commissions: corrections | The owner's manual correction of an order's commission, plus or minus (owner only, a reason, its own row in the journal and on the card, paid with the next payout, never rewriting a paid row, the order's total never below zero), migration 0028 |
| 14 | B-42e 🔍 | Money after a hand-marked paid order | Record the rest of an order's money after the owner marked it paid by hand (closes the gap «money after the owner's manual paid mark», §7) and top up the partner's commission, once, on the difference; tests for underpayment, top-up, overpayment and a refund |
| 15 | B-28 (split, 21/12/2026) | OKRs on real data | Objectives, KRs bound to metrics, scoring, check-ins saved and recomputing progress (A-33) |
| 15 | B-28a | OKRs on real data: server | KR values counted from orders, reviews and partners (`five_star_reviews` added), scores computed from the values, owner's check-in service, integration tests |
| 15 | B-28b | OKRs on real data: screen | Goals check-in sheet saved on the server (a bound KR shows its counted value), screen refreshed from the server, Playwright |
| 15 | B-51 (new, 23/12/2026, split) | First steps as OKRs | The launch plan as global objectives and key results, in the docs and on a page of its own (owner's request); reuses the B-28 tables and services |
| 15 | B-51a | First steps: the plan | `docs/OKR.md` + `docs/OKR.ru.md`: preparation sprint and 60-day sprint, each key result with target, unit and the way it is counted |
| 15 | B-51b 🔍 | First steps: create, edit, load (server) | The owner creates and edits sprints, objectives and key results (journalled, owner only) and loads the B-51a plan once into an installation with no sprint; a sprint knows whether it is preparation, so it never counts for the city launch rule (PLANNER_DEV §3.2); a finished sprint stops counting; a key result can be «later», outside the score; migration 0041, integration tests |
| 15 | B-51c | First steps: page | «Первые шаги» (RU, PT-BR, 390 and 1440 px): both sprints, objectives, key results, the plan loaded and everything edited from here, done marks through the B-28 check-in, progress per objective and per sprint; «Создать спринт» on Goals leads here; Playwright |
| 15 | B-34 (split, 21/12/2026) | Metric events | `metric_events` from core flows, OMTM card on real data, funnel = orders |
| 15 | B-34a | Metric events: writers | Lead intake, quote send, board moves and 5★ reviews write their funnel step; job `metric_events_sync` (every 5 min) writes paid and repeat orders and every step the data shows that the stream lacks, the demo seed too; one event per lead or order and stage |
| 15 | B-34b | Metric events: OMTM card | Metrics OMTM card and its trend counted from the events of the sprint, with its counts and the small-n rule |
| 15 | B-36a 🔍 (split) | Nightly backup + WAL (local) | wal-g base backup 03:00 + WAL archiving ≤ 5 min, `backup_runs`, Telegram on failure |
| 16 | B-29a | Weekly tasks per person: server and board | Tasks of the week added and moved on from Goals and saved (owner: anyone's; manager, contractor: own), linked to KRs, journaled, integration tests, Playwright |
| 16 | B-29b | Weekly tasks per person: Friday review | Friday review on the real data: KR changes over the week from the check-in history, the week's tasks, check-ins saved from the review |
| 16 | B-33 | Morning digest 07:00 | Template message, no LLM, snapshot test; job `morning_digest` queues it for the rule's time (Settings → Notifications) |
| 16 | B-36b 🔍 (split) | Backup encryption + offsite adapter | age encryption, files `rclone sync`, offsite S3 adapter (provider ⏸ §4.3), `backup_verify`, retention 7/4/12 |
| 17 | B-31 ⏸ (split, 21/12/2026) | Real Telegram bot (local) | Owner creates the bot in @BotFather and puts the token in `.env`; long polling; test message received |
| 17 | B-31a 🔍 | Long polling, whitelist, check | Worker reads the bot by long polling; only the owner links chats, strangers get one neutral refusal a day and a journal entry; `npm run telegram:check` (PASS/FAIL per step, `--link`), `docs/RUNBOOK_TELEGRAM.ru.md` |
| 17 | B-31b | Every notification end to end | The missing «new lead» message; each event type with a sender from its source to the Telegram stub (text, recipient, quiet hours) in tests; `telegram:check -- --samples` sends one sample of each to the owner's bot |
| 17 | B-39 (split) | Daily journal file | `journal/YYYY/MM/…jsonl.gz` + CSV; Reports → journal and backups wired |
| 17 | B-39a 🔍 | Daily journal file | Job `audit_daily_export` at 00:10: yesterday's journal (and days missed within 35) to the file storage as `.jsonl.gz` with hashes + readable `.csv`, never rewritten, journalled; integration tests |
| 17 | B-39b 🔍 | Journal and backups screen wired | Reports → «Журнал и копии» from `audit_events` and `backup_runs` with the database, CSV download through the export service (journalled), CSV matches the database |
| 17 | B-37a 🔍 (split, 20/12/2026) | Restore test | Automated restore test: monthly job `restore_test` and `npm run backup -- restore-test`, run in CI on the live store and on the decrypted offsite copy |
| 17 | B-37b 🔍 (split) | Restore runbook + rehearsal | `docs/RUNBOOK_RESTORE.md` (EN and RU), rehearsal on a clean Docker host from the offsite copy (database and files), timed; repeated on the VPS after B-38 |
| 18 | B-38a 🔍 (split) | Production stack, no server yet | Production Compose, Caddy reverse proxy with automatic TLS, GHCR images, release + deploy workflow, `docs/RUNBOOK_UPDATE.md`; tested on a local Docker host |
| 18 | B-38a-1 🔍 | Image and production stack | One image for the panel, the worker and migrations (`Dockerfile`), `deploy/compose.yml` with PostgreSQL, the file storage and Caddy (automatic TLS, 16 MB on photo and receipt uploads, 2 MB elsewhere, webhook secret masked in the log), `/api/health`, the whole stack started and checked in CI |
| 18 | B-38a-2 🔍 | Backups on the server | A server driver for the worker's backup jobs without the Docker socket (ADR 0009 item 4), after B-37 |
| 18 | B-38a-3 🔍 | Images and updates | Images built in CI and published to GHCR, release + deploy workflow, `docs/RUNBOOK_UPDATE.md` |
| 18 | B-44a (new) | Server health: collection and alerts (BACKEND §19) | Host and database numbers every minute in `server_metrics`, hourly rollup and retention, urgent alerts on disk, memory and processor |
| 18 | B-44b (new) | Server health: screen and outside check | Settings → Server wired with 24-hour sparklines and the last incident; free external uptime monitor pinging `/api/health` (B-38a-1); containers and TLS when the host agent (B-43) reports them; the source for the server-health view that BACKEND §11.1 builds later |
| 18 | B-47 🔍 (new) | Money path review | Review of the whole money path against BACKEND.md, full-path e2e on the Inter mock with hand-worked totals, `docs/reviews/money-path-b.md`, blockers fixed before B-38b; also revisit the decision to keep `users` without row-level security (BACKEND B-12a; agent roles are refused by grants, `tests/integration/reporting/users-closed.test.ts`) before the server goes live |
| 19 | B-45 🔍 (new) | Install runbook | `docs/RUNBOOK_INSTALL.md` + `.ru.md` for a non-sysadmin on Windows 11: VPS, SSH, hardening, Docker, secrets, DNS, HTTPS, first owner + 2FA (`owner:create`), offsite backups, restore test, updates, troubleshooting, go-live checklist |
| 20 | B-46 🔍 (new) | Runbook rehearsal | Fresh Ubuntu 24.04 CI runner follows the runbook end to end: stack up, owner + 2FA, sign-in, backup, restore and compare; on every runbook change and weekly; optional owner dry run on a free Hyper-V VM |
| 21 | B-38b 🔍⏸ (split) | Go live on the VPS | Owner buys the VPS and points the domain; install follows `RUNBOOK_INSTALL` word for word and every deviation is fixed in the runbook; deploy, TLS, backups + offsite there, restore rehearsal repeated on the VPS |
| 21 | B-43 🔍 (new) | Updater agent (BACKEND §18; split 21/12/2026: B-43a the agent on the server, B-43b the panel's side, B-43c a real install and rollback in CI; B-43b-2 the screen, B-43b-3 the health report to Telegram after a restart, §18.3; B-43d, decided 22/12/2026: the previous release's image on the new schema in CI, with sign-in and one write, after the first published release and required before the first update of the working server with real data) | Host service on a Unix socket, check / install / rollback / reboot; install stops if backup or image digest check fails; owner re-enters password + 2FA (A-27); Settings → Server and updates wired |
| 22 | B-25b 🔍⏸ (split) | Real Banco Inter | Owner sets Inter credentials and certificate path on the server (outside the repo); mTLS webhook; one real R$ 1 Pix end to end; before it, in main: S1d-3 (late devoluções read), S1d-4 (an inbox Pix the bank gave back in full) and S1d-5 and S1d-6 (a refund typed by hand and the bank's record of the same money, whole, in parts or as one sum for several: matched or held for the owner's word; docs/plans/s1-refunds.md), with the refund screens' buttons for S1d-5 and S1d-6 (S1e-2: mark a bank refund as a typed refund, as several typed refunds, and as typed refunds plus other money for the rest; with only «Это другие деньги» such a clash would count the money twice); and, at the bank, check how Inter chooses a devolução's id and whether a devolução sends a webhook |
| 23 | B-40 | Phase B acceptance | Checklist `docs/acceptance/phase-b.md`, demo on the VPS, one real Pix end to end |

About 55 PRs (42 roadmap tasks, 7 splits, 6 added tasks B-42…B-47). Order inside a wave does not matter; the next wave's task starts as soon as its own dependencies are merged (a wave is a guide, not a wait for the slowest task).

Moved out of Phase B (unchanged from the roadmap): accountant package e-mail and taxes (D1–D3), real AI calls and the AI chat role filter (E1–E4), ads/GA4/social APIs (C, D5).

## 3. Phase B exit gate (roadmap §2)

1. Full order lifecycle works end to end: lead → quote → PDF → wa.me → order → job → Pix charge → webhook → paid → ledger income → payout accrual → review request → KR moves. First locally on mocks (e2e), then **one real Pix** on the VPS (B-25b).
2. **Restore from backup rehearsed** and timed (B-37), once locally and once on the VPS (target RPO ~5 min, RTO ~2 h, BACKEND §9).
3. Panel reachable over HTTPS on the owner's domain; nightly backups and offsite copy run there.
4. Every user signs in with login + password + Google Authenticator code; every role is denied what it may not do (server-side tests, RLS e2e).
5. Install runbook rehearsed green on a clean machine (B-46) and followed word for word on the VPS (B-38b).
6. Money-path review closed with no open blockers (B-47).
7. `docs/acceptance/phase-b.md` signed by the owner. No ClickUp migration (Q12).

## 4. Owner decisions (prices checked 15/12/2026; USD at ≈ R$ 5,74, close of 11/12/2026)

Decided 15/12/2026: recommendations accepted. Playwright LCP check; Team not split by city; demo data left to B-06; VPS Hostinger KVM 2 (bought at B-38b, re-check price); domain: none yet, a new `.com.br` or a subdomain chosen before B-38b; Backblaze B2; Brevo; Inter API requested once the company has an Inter PJ account; dependency list approved; B-42…B-44 added.

Decided 16/12/2026 (B-17): only today's prices reach the client. A draft whose price step has ended, or whose prices or settings changed, is not sent or turned into a PDF until it is saved again, which reprices it; a sent quote is never repriced. Sending makes a new PDF unless the draft's PDF was made the same day, so the client gets the full 7-day validity.

Sizing from BACKEND §1, §9, §18, §19: one Next.js app + one worker + PostgreSQL + S3 file storage (SeaweedFS) + Caddy + updater agent in Docker. Images are built in CI (GHCR), so the server does not compile. Minimum 2 vCPU / 4 GB RAM / 80 GB SSD; 8 GB RAM gives room for Postgres cache and backups. Region: Brazil (São Paulo is ~600 km from Blumenau).

### 4.1 Production VPS (bought at B-38b, near the end of Phase B)

| Option | Plan | Price | Notes |
|---|---|---|---|
| **Hostinger** (recommended) | KVM 2: 2 vCPU, 8 GB, 100 GB NVMe | R$ 43,99/month with 24 months paid upfront (R$ 1.055,76, up to 12 instalments); renews at R$ 77,99/month | Brazil data centre (city not named on the page); weekly backups included; no monthly billing |
| Vultr São Paulo | Regular: 2 vCPU, 4 GB, 80 GB | US$ 20/month ≈ R$ 115 (4 vCPU / 8 GB: US$ 40 ≈ R$ 230) | Billed monthly in USD, cancel any time; São Paulo confirmed |
| Locaweb Cloud | Medium: 2 vCPU, 4 GB, 80 GB (Large 2 vCPU / 8 GB: R$ 160) | R$ 80/month | Brazilian company, billed in BRL; data-centre city not stated on the page (`UNVERIFIED`) |

Sources: [Hostinger VPS (BR)](https://www.hostinger.com/br/vps-hosting), [Hostinger VPS Brazil](https://www.hostinger.com/vps/servers/brazil), [Vultr pricing](https://www.vultr.com/pricing/), [Vultr São Paulo](https://blogs.vultr.com/ol-brasil-vultrs-20th-cloud-location-is-in-so-paulo), [Locaweb Cloud prices](https://www.locaweb.com.br/locaweb-cloud/precos/). Prices are re-checked before purchase.

### 4.2 Domain
- Subdomain of a domain the company already has (e.g. `painel.<domain>`): free, one DNS record.
- New `.com.br` at Registro.br: R$ 40/year ([Registro.br](https://registro.br/dominio/)).
Recommendation: a subdomain if the company already has a site domain; otherwise a new `.com.br`.

### 4.3 Offsite backup storage (different provider than the VPS, BACKEND §9)
- **Backblaze B2** (recommended): US$ 6,95 per TB-month, first 10 GB free, no minimum duration ([Backblaze](https://www.backblaze.com/pricing.md)). Expected size in year one is well under 10 GB, so likely free at first.
- Cloudflare R2: 10 GB free, then US$ 0,0185 per GB-month for new accounts from 01/01/2027, free egress ([Cloudflare R2](https://developers.cloudflare.com/r2/pricing/)).
Needed at B-36b (adapter is built on the local S3 file storage first).

### 4.4 E-mail (SMTP) for invites and password reset
- **Brevo free** (recommended): 300 e-mails/day, paid plans from US$ 9/month ([Brevo](https://www.brevo.com/free-smtp-server)). Needs a sender address on the company domain (DNS records). Needed at B-12 / B-08 reset; mock until then.

### 4.5 Banco Inter Pix credentials
Built and tested on the mock (B-22…B-25a). Real use needs a Banco Inter PJ account with API access (client id/secret, certificate, Pix key) and the VPS (public HTTPS + mTLS). Recommendation: request API access when B-24 is merged, so the credentials are ready at B-25b. Bank fees for Pix were not checked here.

### 4.6 Dependencies for Phase B (one approval for the list)
All free and open source: `drizzle-orm` + `drizzle-kit`, `pg`, `pg-boss`, `better-auth` (ADR at B-08), `@node-rs/argon2`, `otplib` (TOTP), `uqr` (QR code of the 2FA setup, owner 15/12/2026, B-09a), `zod` (if not already present), `@react-pdf/renderer`, `grammy`, `sharp` (image resize, EXIF strip), `pino`, AWS S3 client (`@aws-sdk/client-s3`) for the S3 file storage (SeaweedFS, ADR 0004) / B2. Server-side tools in Docker images, not npm: `wal-g`, `age`, `rclone`, Caddy. Error tracker (Sentry free tier or self-hosted GlitchTip) and external uptime monitor are chosen at B-38a.

### 4.7 Three tasks not in the roadmap
Partner commissions, updater agent (BACKEND §18) and server health (BACKEND §19) are in BACKEND.md but have no roadmap task. Recommendation: add them to Phase B (B-42 in wave 14, B-43 and B-44 in waves 18–19); B-44 also collects the server-health data that the agent view for the server (BACKEND §11.1) will read, because the panel is meant for daily use on the server.

### 4.8 Go-live safety tasks (owner, 15/12/2026)
The owner asked for a complete guide, at the end of the work, to install the panel on the server and connect it to the domain, and stressed that it will run real money, staff pay and client finances. The plan had restore and update runbooks (B-37, B-43) but no install guide, no rehearsal of the install on a clean machine, and no review of the whole money path. Added B-45 (install runbook, English and Russian), B-46 (rehearsal on a fresh GitHub-hosted runner, free; a paid test server only with the owner's yes) and B-47 (money-path review with a hand-worked full-path e2e). B-38b now waits for B-46 and B-47. Payroll and taxes are Phase D, so B-47 is repeated with them before the Phase D gate.

## 5. Already decided (no question)

- Sign-in for **every** role: login + password + Google Authenticator TOTP (owner, 13/12/2026; BACKEND §7). Roadmap B-09 still says "owner and manager"; the roadmap is updated to "all roles".
- From Phase A reviews, carried into the tasks above: TOTP enrolment at first sign-in, backup codes, attempt limit, owner resets 2FA with audit, owner-lost-phone procedure, sign-out of all devices on password change (B-09); public routes and removal of the demo role switcher, manager rights per PLANNER_DEV §4 (B-10); matrix edits with audit, SMTP invites (B-12); repository row filter + Postgres RLS (B-11); every CSV export logged (B-06a…c); Pix matched from the unmatched inbox updates the same income record (B-25c); commission accrual and audit on partner terms (B-42); check-ins saved and recomputing progress (B-28); template editing (B-35); install stops on failed backup or digest check, re-auth before install (B-43).
- Production runs on the owner's own rented VPS; Vercel was only for the Phase A test.
- No GitHub Pro: `main` stays without branch protection; the rule "never push to `main`" is kept by process.

## 6. Open Phase A items

1. **Performance check (A-36 §7).** Options: Lighthouse as a dev dependency (~19,5 MB + ~20 packages, minutes of CI); a Playwright LCP check with 4G + CPU throttling (no new dependency, under a minute); or skip until the server. Recommendation: Playwright check, as one small PR before B-01.
2. **Team by city.** One installer works both cities, so Team is not split by the city tabs. Recommendation: keep.
3. **Demo data alignment.** Recommendation: leave it; B-06 makes every screen read one database, which removes the differences listed in `phase-a.md` §6.
4. **Sign-off.** The roadmap gate is the owner's sign-off of `docs/acceptance/phase-a.md`. The owner reviewed the preview on 15/12/2026 and is satisfied so far; his "yes" to this plan is recorded as Phase A acceptance unless he lists fixes.

## 7. Gaps found during Phase B work (no task yet)

- **The margin of an order does not count a partner's commission (B-42).** `computeMargin` (§4.5) counts installer pay, materials and travel; an order brought by a partner also costs the commission accrued on it. The P&L counts it once paid (a `payouts` expense). Adding it to the margin needs the margin engine and the snapshot of B-19b.
- **`v_partners` has no «commission due» yet (B-42).** BACKEND §11.1 lists the commission due per partner in `v_partners`; the view (B-41a-2) has the rate only. Add the accrued, not yet paid sum from `partner_commissions` (owner only, like the rate; the manager's narrow read of ADR 0011 decides whether the manager sees the sum without the terms). **Closed by B-42f** (`commission_due_cents`, owner only).
- **Mailing chats and later client changes (B-35 review).** A prepared marketing chat keeps the wa.me link (with the phone) and the text it was prepared with. When a client phone change and the LGPD deletion of a client land, build the wa.me link at «Открыть чат» from the client's current phone instead of the stored one, and clear `rendered_text` / `wa_link` of the client's queued messages on deletion. Today an erased client's chat is already refused at opening (`NO_CONSENT`).
- **Case answer times have no Settings screen (B-20).** The 24 h / 72 h answer times live in the setting `cases.rules` (BACKEND §4.11); there is no field for them in Settings yet, so changing them means a new settings row. Fits a small Settings task next to the other rule editors. **Closed by B-20b** (Settings → «Компания» → «Кейсы: срок ответа»).
- **Client consent before a job photo goes on social media.** Not part of B-20: cases store no photos (the client sends them on WhatsApp), and no Phase B screen puts a job photo into a post. The consent flag (BACKEND §10) becomes a gate for the first feature that picks a job photo for a social post (social APIs, Phase C/D5); it needs a column and a check there, decided with that task.
- **Money that arrives after the owner's manual paid mark (B-14).** The override marks an order paid without a payment row, and a paid order takes no further payment («Оплата получена» refuses it), so cash or a transfer that later reaches the company for that order has no place to be recorded against it yet. Needs a task that books it on the paid order (its ledger income, the override cleared or kept) without touching invariant 2; until then the owner notes it by hand. **Closed by B-42e** (the rest by hand or from the inbox, the partner's commission topped up per payment, the override cleared once the money is complete); still open: a late first commission for an order that had none at the mark (the owner's decision).
