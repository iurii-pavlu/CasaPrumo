# Phase B — acceptance (draft)

> **Кратко (RU).** Черновик приёмки фазы B (задача B-40). По каждому из семи пунктов выхода из фазы (`docs/plans/phase-b.md` §3) здесь написано, что уже это доказывает (тест, репетиция в CI, шаг инструкции), что ещё не сделано, и что может сделать только владелец или что ждёт домена, сервера (VPS) и счёта Banco Inter. Пункт отмечен «прошёл» только если проверка была видна зелёной; дата и коммит указаны. Сейчас **ни один пункт целиком не закрыт**: везде остаётся часть, которая ждёт сервера, домена, счёта Inter или подписи владельца. Подпись владельца — в конце, после демонстрации на сервере и одного настоящего Pix.

Roadmap task B-40, the gate of Phase B (`docs/06_roadmap.md`, `docs/plans/phase-b.md` §3). This is a **draft**: it records where each gate item stands, so that the last steps on the server are a short, known list. It becomes the acceptance document when every line below is ticked, the owner has seen the demo on the server, one real Pix has gone through, and the owner has signed §9.

## 1. How to read this file

- **Seen passing** means a check that was seen green, with the commit and the date. Nothing is ticked from memory or because it should work.
- CI runs on a clean GitHub machine, not on the owner's PC and not on the server. A CI rehearsal proves the steps and the code; it does not replace the run on the server.
- **Waits for:** what the item still needs that nobody can do from the repository.
  - **Owner** — only the owner can do it (an account, a purchase, a decision, a signature).
  - **VPS** — the production server in Brazil (B-38b; Hostinger KVM 2 approved, bought at the end of Phase B).
  - **Domain** — the owner's domain and its DNS (B-38).
  - **Inter** — the Banco Inter PJ account and its Pix API credentials (B-25b).
- Evidence names files in the repository, CI jobs (`.github/workflows/`) and runbook steps (`docs/RUNBOOK_*.md`).

Status at the time of writing (22/12/2026, evening): `main` at `aceb039`. Of the 18 PRs the owner approved on 22/12, 11 are in `main` (#127, #130, #159, #160, #161, #162, #163, #167, #169, #171, #172); the other 7 are approved and queued. PRs that are not yet in `main` are named as **open** below; they do not count as evidence until they are merged and green.

## 2. Gate 1 — the full order lifecycle

> lead → quote → PDF → wa.me → order → job → Pix charge → webhook → paid → ledger income → payout accrual → review request → KR moves. First locally on mocks (e2e), then **one real Pix** on the VPS (B-25b).

**What proves it now (on the Inter mock, in `main`)** — each step has its own test against PostgreSQL; seen passing in CI on `137453d` (22/12/2026: «Database migrations and integration tests», «Playwright real sign-in»):

| Step | Integration test (`tests/integration/`) | Browser test on the database (`tests/e2e-auth/`) |
| --- | --- | --- |
| Lead | `leads/intake.test.ts` | `new-lead.spec.ts` |
| Quote, PDF, wa.me | `quotes/quote-service.test.ts`, `quotes/quote-pdf.test.ts`, `quotes/quote-send.test.ts` | `quote-send.spec.ts`, `margin.spec.ts` |
| Order moves | `orders/moves.test.ts` | — |
| Job (Start, Finish, photos, Pix charge) | `installer/job-flow.test.ts`, `installer/photos.test.ts`, `installer/pix-charge.test.ts` | `installer-jobs.spec.ts` |
| Webhook, paid, partly paid, unmatched, reconcile | `payments/webhook.test.ts`, `payments/booking.test.ts`, `payments/match.test.ts`, `payments/reconcile.test.ts`, `payments/concurrency.test.ts` | `pix-match.spec.ts` |
| Ledger income, payout accrual | `payments/booking.test.ts`, `finance/ledger.test.ts` | — |
| Partner commission | `partners/commissions.test.ts`, `partners/late-money.test.ts` | — |
| Margin | `margin/margin.test.ts`, `margin/snapshot.test.ts` | `margin.spec.ts` |
| Review request | `reviews/review-requests.test.ts` | `review-request.spec.ts` |
| KR moves | `goals/okrs.test.ts`, `goals/friday-review.test.ts` | `okr-checkin.spec.ts`, `metrics-omtm.spec.ts` |

**Still open:**
- [ ] One test over the **whole** path in one go, with totals worked out by hand: `tests/integration/payments/money-path.test.ts` in **#168** (B-47, approved, queued after #161). It uses the server's own «Клиент согласился» step only once **#170** (B1a) is in `main` (the B-47 thread then replaces the test's agree step and repeats the review).
- [x] Installer pay models and saved payouts: **#169**, **#171** (B2), merged 22/12/2026; all 9 checks **seen passing** on `main` at `dcf5c1d`.
- [ ] **One real Pix** end to end on the server: a real charge paid from a real bank app, the webhook received, the order paid, the income in the books, the payout accrued (B-25b). **Waits for:** Inter, VPS, Domain (the webhook needs the public HTTPS address). **Owner:** opens the Inter PJ account, issues the API certificate, pays the test Pix from his phone.

## 3. Gate 2 — restore from backup, rehearsed and timed

> Restore from backup rehearsed and timed (B-37), once locally and once on the VPS (target RPO ~5 min, RTO ~2 h, BACKEND §9).

**What proves it now:**
- [x] «Restore rehearsal with the PC commands» (`docs/RUNBOOK_RESTORE.md`, «Practising on the PC», steps 3–11) on a clean CI machine: an old setup makes a backup, writes data after it, copies everything offsite and is destroyed; the restore runs with a **new** `.env`. It checks the row counts, a row written after the backup, the activity journal's chain, a job photo, a fresh backup and `restore-test` after it, the refusal of a restore over live data without `--replace`, and a point-in-time restore. **Seen passing** on `137453d`, 22/12/2026, total **1 min 2 s**.
- [x] «Restore rehearsal on a clean server» (`docs/RUNBOOK_RESTORE.md` steps 4–12 on the server's own stack `deploy/compose.yml`, with an offsite provider over HTTPS standing in for Backblaze B2). **Seen passing** on `137453d`, 22/12/2026, total **0 min 56 s**.
- RPO: the database ships its write-ahead log every 5 minutes at most (`archive_timeout=300` in `docker-compose.yml` and `deploy/compose.yml`), and the WAL check job warns when it stops (BACKEND §9). This is the configured bound; the rehearsals prove that data written after the backup comes back, they do not measure the 5 minutes.

**Still open:**
- [ ] The restore on the owner's own PC (Windows, Docker Desktop), timed, following `RUNBOOK_RESTORE.md` «Practising on the PC». **Owner:** runs it once; it needs his PC, not the server.
- [ ] The restore on the VPS, timed, from the real offsite copy (Backblaze B2), against the RTO of ~2 h. **Waits for:** VPS, the B2 account. **Owner:** creates the B2 bucket and its key (free tier, approved).

## 4. Gate 3 — the panel on the owner's domain, backups running there

> Panel reachable over HTTPS on the owner's domain; nightly backups and offsite copy run there.

**What proves it now:**
- [x] «Production stack (Docker Compose, Caddy, health)»: the server's stack starts behind Caddy with TLS and answers its health check (a CI certificate authority stands in for the real certificate). **Seen passing** on `137453d`, 22/12/2026.
- [x] The backup jobs exist and are tested: `tests/integration/backups/` (backup, files, offsite, verify, retention, restore test), and the worker's schedule (`src/server/jobs/registry.ts`: `backup_nightly`, `backup_wal_check`, `backup_offsite`, `backup_files`, `backup_verify`, `backup_retention`, `restore_test`). **Seen passing** in «Database migrations and integration tests» on `137453d`.

**Still open:**
- [ ] `https://<domain>` opens the panel with a real certificate. **Waits for:** Domain, VPS. **Owner:** buys the domain, points the DNS (subdomain approved).
- [ ] The first nightly backup and the first offsite copy on the server, seen in Reports → «Журнал и копии» the next morning. **Waits for:** VPS, the B2 account.
- [ ] Telegram alerts reach the owner from the server (backup failed, server short of resources, journal chain, a background job failed or missed its run once **#188** is in `main`). **Owner:** revokes the test bot token posted in the chat on 21/12, makes the real bot, runs `npm run telegram:check` (`docs/RUNBOOK_TELEGRAM.md`).

## 5. Gate 4 — sign-in and what each role may not do

> Every user signs in with login + password + Google Authenticator code; every role is denied what it may not do (server-side tests, RLS e2e).

**What proves it now** — seen passing on `137453d`, 22/12/2026:
- [x] «Playwright real sign-in»: `sign-in.spec.ts` (wrong password refused, the phone set up at the first sign-in, sign-out ends the session, password reset by the e-mailed link), `account.spec.ts`, `users.spec.ts` (invitations).
- [x] `access.spec.ts`: signed out, every screen sends to the login and the export answers 401; signed in, the role decides what opens.
- [x] Row-level security: `tests/integration/access/row-level-security.test.ts` (an installer sees only own jobs and changes nothing directly; the accountant is read-only; the manager has no books or payroll; a contractor sees no clients; no scope shows nothing) and `role-permissions.test.ts`; the agents' roles cannot read the users and sign-in tables (#162).

**Still open:**
- [ ] The database's own check on who may change roles and settings: **#186** (S5, open, in review).
- [ ] Buttons hidden by role where the server already refuses: **#163**, merged 22/12/2026 (`aceb039`); the checks on `main` were still running when this was written, so it is not ticked yet.
- [ ] Unmarked writes to people, roles and settings refused too: **#189** (S5b, open, in review).
- [ ] Every real person on the server signs in once with password and Google Authenticator. **Owner:** creates his account on the server (`sh deploy/panel.sh owner-create`, `docs/RUNBOOK_INSTALL.md`), enrols his phone (`docs/RUNBOOK_2FA.md`), invites the team; each person enrols their own phone. **Waits for:** VPS, Domain, the SMTP account (Brevo, approved) for the invitation e-mails.

## 6. Gate 5 — the install runbook

> Install runbook rehearsed green on a clean machine (B-46) and followed word for word on the VPS (B-38b).

**What proves it now:**
- [x] «Install rehearsal on a clean machine (RUNBOOK_INSTALL)» (#127): steps 15–30 of `docs/RUNBOOK_INSTALL.md` with the guide's own commands, then the starting data (step 31, #172). **Seen passing** on `137453d`, 22/12/2026.
- [x] «Server preparation rehearsal (RUNBOOK_INSTALL steps 3–14)» (#130): a fresh Ubuntu 24.04 server; root and passwords refused after step 11, the firewall, automatic updates and fail2ban. **Seen passing** on `137453d`, 22/12/2026.
- The guide exists in English and Russian with the same steps (`RUNBOOK_INSTALL.md`, `RUNBOOK_INSTALL.ru.md`); CI checks that both have the same step numbers.

**Still open:**
- [ ] The updater's install step and its rehearsal: **#157**, **#158** (approved, queued) and **#182** (B-43c, in review).
- [ ] Follow the guide word for word on the VPS, noting every place where it differs (B-38b). **Waits for:** VPS, Domain. **Owner:** buys the server (approved: Hostinger KVM 2 in Brazil), keeps the root password and the SSH key, and does the steps the guide marks as his (the password manager, the master key `SECRETS_MASTER_KEY`, the starting data file `deploy/starting-data.local.json` checked and set to `confirmedByOwner: true`).

## 7. Gate 6 — the money-path review

> Money-path review closed with no open blockers (B-47).

**Where it stands:** the review is written (`docs/reviews/money-path-b.md`, in **#168**, approved, queued). It found the sums correct and **not ready for real money**: three blockers (B1–B3) and five safety items (S1–S5).

- [ ] B1 «Клиент согласился» on the server: **#170** (B1a, approved, queued), **#179**, **#177** (B1b, approved, wait for the owner's merge word).
- [x] B2 installer pay models and saved payouts: **#169**, **#171**, merged 22/12/2026, checks green on `main` at `dcf5c1d`.
- [x] B3 starting data of a new installation: **#172**, merged 22/12/2026 (`5456cd0`), CI green.
- [ ] S1 refunds and mistaken payments: rules agreed by the owner on 22/12; not built yet.
- [ ] S2 Telegram alerts on refunds: **#178** (approved, waits for the owner's merge word).
- [ ] S3 one bad Pix record no longer stops the reconcile: **#174** (approved, waits for the owner's merge word).
- [ ] S4 nightly books check: **#187** (open; the reviewer's two changes are pushed, back in review).
- [ ] S5 database write guard on roles and settings: **#186** (open, approved by the reviewer, waits for the owner's word), and its follow-up S5b **#189** (open, in review).
- [ ] S6 the owner told when a background job fails or misses its run, and an outside check for a stopped worker: **#188** (open, in review).
- [ ] The B-47 reviewer repeats the review once these are in `main`, and closes it with no open blockers.

## 8. Gate 7 — the owner's signature

> `docs/acceptance/phase-b.md` signed by the owner. No ClickUp migration (Q12).

- [ ] The demo on the server, with the owner: one order from the lead to the paid Pix and the review request, on his phone (390 px) and on a computer. **Waits for:** gates 1–6.
- [ ] The owner's own list, which he asked for on 21/12: everything only he can do, gathered from §2–§7 (accounts, purchases, keys, enrolment, the first real Pix). It is written out in full when the server is bought.
- [ ] No ClickUp migration (Q12): nothing to do.

## 9. Signature

Phase B is accepted when every line in §2–§8 is ticked.

Notes and what was wrong:

&nbsp;

Accepted by the owner: ____________________  Date: ____/____/2027
