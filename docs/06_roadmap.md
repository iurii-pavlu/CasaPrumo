# 06 — Roadmap: phases A–E → epics → tasks

> **Кратко (RU).** Роадмап от прототипа до агентов. Фаза A и фаза B разбиты на задачи не больше одного дня для агента: у каждой есть зависимости, файлы и как проверить. Фазы C–E пока на уровне эпиков, детализирую их перед стартом каждой фазы.
> Фаза A: сначала общий фундамент (8 задач подряд), затем экраны волнами по 3 параллельных треда. Первая волна — экраны, которые работают на спринт: Заказы, Смета, телефон мастера, Цели.
> Узкое место — твоё ревью: в фазе A около 35 PR. Предлагаю ревьюить пачками по волне, а не по одному.
> Задачи про деньги, права, авторизацию, Pix, вебхуки, зарплату, налоги и бэкапы помечены 🔍: после них отдельный тред проверяет PR по `BACKEND.md`.
> Допущения помечены `ASSUMPTION` и сведены в раздел 8; они согласованы с вариантами по умолчанию в `00_questions.md` (Q1 — фаза A двумя срезами, Q10 — тест телефона по домашнему Wi-Fi).
> Экраны и их ID (S-xx) описаны в `03_screens.md`.

---

## 1. How to read a task

| Field | Meaning |
|---|---|
| **ID** | `A-07`, `B-15` … Thread name = `A-07 Shared components`. Branch = `feat/a-07-shared-components` (`docs/…`, `fix/…` where it fits). |
| **Depends** | Tasks whose PRs must be merged first. |
| **Files** | Where the change most likely lands (paths assume the structure set in A-01). |
| **Done when** | Task-specific acceptance on top of the common DoD below. |
| 🔍 | Needs a separate review thread against `docs/BACKEND.md` before the owner merges. |
| ⏸ | Needs the owner's approval before it starts (paid service, hosting, real credentials, destructive change). |

**Common definition of done (every task):** small PR with Conventional Commits; `npm run typecheck`, `npm run lint`, `npm test` pass; UI tasks: screen checked in a browser at 390 px and 1440 px with no console errors, Playwright smoke test added/updated for both widths, screenshots of both widths in the PR; all UI strings as i18n keys in `ru` and `pt-BR`; docs and `CHANGELOG.md` updated in the same PR; no secrets; demo data only (no real names, phones, addresses).

**Assumed folder structure** (fixed in A-01, `ASSUMPTION` until `05_architecture.md` and the new `CLAUDE.md` confirm it):

```
src/app/(shell)/<section>/…      owner/manager/contractor/accountant routes
src/app/m/…                      installer app
src/components/ui/               shadcn primitives
src/components/shell/            top bar, dock, city tabs, footer, bottom bar, chat panel
src/components/blocks/           shared business components (KPI tile, KR bar, event card…)
src/features/<section>/          screen-specific components and view models
src/demo/                        typed demo seed + selectors (Phase A data source)
src/i18n/                        next-intl config, messages/ru.json, messages/pt-BR.json, formatters
src/lib/                         money, dates, permissions matrix
tests/e2e/                       Playwright smoke tests
```

---

## 2. Phase overview and gates

| Phase | Goal | Size (tasks) | Gate (from PLANNER_DEV §8) |
|---|---|---|---|
| **A** Clickable prototype | All screens, all roles, RU + PT-BR, mobile + desktop, demo data, no backend | 35 | Owner and installer accept the prototype on their phones |
| **B** Core | DB, auth/RBAC, Orders, ClickUp migration, Goals, Jobs, Ledger, Inter Pix, wa.me, Telegram, 5 priority features, journal, backups | 42 | All orders run through the panel; ClickUp off; restore from backup tested |
| **C** Marketing & metrics | GA4, Meta/Google Ads spend, attribution, ManyChat, AI visibility, Metrics, contractor panel, reports | ~25 (epics) | CAC per channel calculated automatically |
| **D** Finance & Social | Payroll, taxes, accountant package, social publishing and stats | ~20 (epics) | First accountant package sent from the panel |
| **E** Agents | Planner, Worker, anomaly explanations, experiment drafts, WhatsApp Cloud API | ~15 (epics) | Starts after 4–6 weeks of real data |

**Sprint warning.** The 60-day sales sprint is on day 12. Phase A adds no business value by itself; the first paying-off features (quote calculator, follow-ups, review requests, Pix) arrive in Phase B. Recommendation, `ASSUMPTION`: build Phase A wave 1 (the sprint screens), let the owner test it on the phone, then decide whether waves 2–3 run before Phase B or in parallel with Phase B's first epics. Section 7 shows this alternative order.

---

## 3. Phase A — clickable prototype

Parallelism: A-01…A-08 run **sequentially** in one thread each (they touch the shell and shared files). From A-10 on, at most **3 screen threads at a time**; each screen owns its `src/features/<section>/` folder and its own i18n namespace file to avoid merge conflicts (`ASSUMPTION`: messages split per namespace, `src/i18n/messages/<locale>/<namespace>.json`).

### Epic A1 — Foundation (sequential)

| ID | Task | Depends | Files | Done when |
|---|---|---|---|---|
| A-01 | **Scaffold**: Next.js (App Router) + TypeScript strict, ESLint, Prettier, Vitest, Playwright (390 + 1440 projects), `.gitattributes` (LF), `.editorconfig`, `.nvmrc`, cross-platform npm scripts (no bash), GitHub Actions CI (typecheck, lint, unit, e2e on Chromium), `CHANGELOG.md`, PR template | — | root config files, `.github/`, `src/app/layout.tsx`, `tests/e2e/smoke.spec.ts` | `npm run dev` works on Windows and Linux; CI green on the PR; a placeholder page passes the smoke test at both widths |
| A-02 | **Design tokens**: Tailwind theme (palette `#26313B`, window `rgba(238,241,244,0.9)`, accent `#1F5FAE`, event colours), Inter with Cyrillic, radii, shadows, spacing; shadcn/ui init with Button, Card, Tabs, Table, Sheet, Dialog, Tooltip, Toast | A-01 | `tailwind.config.ts`, `src/styles/`, `src/components/ui/` | A `/dev/tokens` page shows colours, type scale and primitives (dev only); contrast AA checked for text colours |
| A-03 | **i18n**: next-intl with RU and PT-BR, locale in cookie, RU/PT switch component, formatters (BRL `R$ 1.180`, `DD/MM/YYYY`, 24 h, `America/Sao_Paulo`), script `npm run i18n:check` that fails on missing or unused keys | A-01 | `src/i18n/`, `scripts/i18n-check.ts` | Switching language re-renders without reload; unit tests for formatters; `i18n:check` runs in CI |
| A-04 | **Demo seed**: typed model mirroring BACKEND §2 names (clients, orders, quotes, jobs, payments, KRs, tasks, channels, metric events, journal, settings) + selectors; data exactly as `03_screens.md` §9; anchor clock fixed at 07/12/2026 17:42 | A-01 | `src/demo/*.ts`, `src/demo/selectors.ts` | Unit test asserts cross-screen numbers agree (paid orders 7, cash 8.430, funnel 31→14→11→5→4→3, week revenue 4.870); no real personal data |
| A-05 | **Desktop shell**: blurred SC-coast background (CSS/SVG, lazy), window, top bar (name, section, dock with 11 icons + active dot, cash + delta, sprint day, clock, gear), city tabs with locked cities + tooltip, footer shortcuts, chat pill; keyboard F1/F2/V/Esc; plain-view toggle (persisted) | A-02, A-03, A-04 | `src/components/shell/*`, `src/app/(shell)/layout.tsx` | Empty section pages render inside the shell; plain view renders without the background; Playwright: dock navigates to every section |
| A-06 | **Mobile shell + roles**: bottom bar (Цели, Заказы, Монтажи, Финансы, Ещё) + "Ещё" sheet; responsive rules from 03 §4.2; demo **role switcher**; navigation filtered by the role matrix (03 §8); `src/lib/permissions.ts` as the single matrix used by nav and by screens | A-05 | `src/components/shell/BottomBar.tsx`, `MoreSheet.tsx`, `RoleSwitcher.tsx`, `src/lib/permissions.ts` | Unit test of the matrix; e2e: each role sees only its sections at 390 px |
| A-07 | **Shared blocks**: KPI tile, KR progress bar, event card (5 types), tabbed sortable table with totals and footnote, status chip, masked value, drawer/sheet, toast; `ScreenState` wrapper implementing `?state=loading|empty|error` and the small-n greying rule | A-02, A-03 | `src/components/blocks/*` | `/dev/blocks` page shows every block in all states; unit tests for sorting and small-n rule |
| A-08 | **AI chat panel (demo)**: right panel / mobile sheet, context line from the current screen, canned Q/A per screen from the seed, follow-up chips, "Источник" line, "Discuss with AI" action helper | A-05, A-07 | `src/components/shell/ChatPanel.tsx`, `src/demo/chat.ts` | Opens via pill, F2 and the action; Esc closes; e2e at both widths |
| A-09 | **Phone testing + PWA**: `npm run dev:lan` (dev server on the LAN IP, cross-platform) and a short how-to; PWA manifest and icons from the logo. ⏸ Optional follow-up only after approval: private preview on Cloudflare Pages behind Cloudflare Access (free tier, `UNVERIFIED`); Vercel Hobby not proposed (non-commercial terms, see `00_questions.md` Q10) | A-06 | `package.json`, `scripts/dev-lan.ts`, `public/manifest.webmanifest`, `docs/adr/0001-phone-testing.md` | Owner opens the prototype on his phone over home Wi-Fi; "Add to home screen" works on Android |

### Epic A2 — Wave 1: sprint screens (3 parallel threads)

| ID | Task | Screens | Depends | Files | Done when |
|---|---|---|---|---|---|
| A-10 | **Orders pipeline**: KPI strip, tabs shell, 6-column pipeline, order cards, client drawer, move-card flow with refusal reason and paid-override confirm; mobile column selector | S-04 | A-07, A-08 | `src/features/orders/*`, `src/app/(shell)/orders/page.tsx` | Matches `Market.dc.html` at 1440; mobile per 03 §S-04; plain view = table |
| A-11 | **Quote calculator**: items, price step chip, modifiers, travel fee, total vs R$ 750 warning, upsell chips that recalc, PT-BR message, follow-up toggle, owner-only margin card, static PDF preview page | S-10 | A-07 | `src/features/quote/*`, `src/lib/money.ts` | Matches `Quote.dc.html`; unit tests for the calc in integer centavos (reused in B-15); manager role hides margin |
| A-12 | **Installer Hoje + job flow**: route list, current job card, checklist, Iniciar → Finalizar (photo stubs) → Pix QR → "Simular pagamento" → Pago → Pedir avaliação; monthly target strip; states incl. Pix error | S-26 | A-06, A-07 | `src/app/m/*`, `src/features/installer/*` | Matches `Workshop.dc.html`; tap targets ≥ 48 px; full flow in e2e at 390 px |
| A-13 | **Goals home**: sprint card with launch conditions, finance week, 4 objectives with KRs, tasks of the week per person, check-in sheet, Planner draft button | S-01 | A-07, A-08 | `src/features/goals/*` | Matches `Main.dc.html`; mobile order per spec |
| A-14 | **Installer chat + Agenda / Estoque / Perfil**: work-only chat sheet with chips, refusal, quota line; three tabs | S-27, S-28 | A-12 | `src/features/installer/*` | Chips answer from the seed without "LLM"; off-topic → fixed refusal; quota counter decrements |

### Epic A3 — Wave 2: rest of Orders, Jobs, Marketing, Metrics

| ID | Task | Screens | Depends | Done when |
|---|---|---|---|---|
| A-15 | Orders → New lead sheet (campaign code parsing from pasted wa.me text, phone dedupe hint) + To follow up today tab | S-08, S-09 | A-10 | New lead appears in the pipeline; follow-up "Открыть WhatsApp" marks the item |
| A-16 | Orders → Clients table + segments builder + LGPD export/delete confirms | S-05 | A-10 | Segment count excludes non-consented clients and shows how many |
| A-17 | Orders → Cases + Price test | S-06, S-07 | A-10 | Overdue SLA red; price-step table greys small n |
| A-18 | Jobs → schedule week grid / day list + job detail + stock & tools | S-11, S-12, S-13 | A-07 | Load "13 из 18" consistent with Metrics |
| A-19 | Marketing — city card, GA4 card, events feed, Channels/Campaigns/Social tabs | S-16 | A-07 | Matches `Billboard.dc.html`; events open their records |
| A-20 | Metrics — OMTM hero with trend chart, alerts, funnel, leading indicators, channels table, period selector | S-17 (main tab) | A-07 | Matches `Metrics.dc.html` main area; chart has a table equivalent in plain view |
| A-21 | Metrics — AI visibility card, experiment of the week, unit economics, data freshness strip, other tabs (Каналы, Юнит-экономика, Тревоги и пороги, Эксперименты) | S-17 | A-20 | Every tab renders with seed data; threshold edit sheet works locally |

### Epic A4 — Wave 3: Finance, Reports, Settings, the remaining sections

| ID | Task | Screens | Depends | Done when |
|---|---|---|---|---|
| A-22 | Finance — Сводка, Операции (ledger + add entry with receipt stub), P&L | S-14 | A-07 | Numbers agree with Goals and top bar |
| A-23 | Finance — Выплаты, Налоги ("оценка" labels), Pix без заказа, Пакет бухгалтеру; accountant read-only mode | S-14 | A-22 | Accountant role cannot edit; export buttons produce demo CSV |
| A-24 | Reports — backup cards, journal with filters and CSV download, Report builder (static), AI usage | S-21, S-22, S-23 | A-07 | Matches `Log.dc.html`; filters combine |
| A-25 | Settings — tabs shell + ИИ и уведомления (AI connections, routing, Telegram, notification rules) | S-24 | A-07 | Matches `Settings.dc.html`; key fields write-only (masked after save) |
| A-26 | Settings — Сервер и обновления + Резервные копии (update flow simulated step by step) | S-24 | A-25 | Matches `Server.dc.html`; "Установить" plays the 5 steps |
| A-27 | Settings — Компания (cities, stages and launch rule, price list, steps, modifiers, travel fees, statuses, working hours), Пользователи и права (matrix), Интеграции (adapter rows with env var names, no secret fields) | S-24 | A-25 | Changing target ticket R$ 750 updates the quote warning (shared seed state) |
| A-28 | Team — list + person card (grade, skills matrix, target, stats, pay model, tools) | S-15 | A-07 | Rankings hidden by default |
| A-29 | Partners — table + partner card | S-19 | A-07 | KR "2 / 5" agrees with Goals |
| A-30 | Mailing — templates, queue with one-by-one bulk mode, send log, consent rule | S-20 | A-16 | Non-consented clients never enter the queue |
| A-31 | Social — calendar, composer with per-network warnings, stats, connected accounts | S-18 | A-07 | TikTok/GBP warnings shown |
| A-32 | Goals — Planner plan draft (approve/edit/reject) + Friday review | S-02, S-03 | A-13 | Approved draft tasks appear on Goals |
| A-33 | Contractor panel + content-contractor Social view | S-25 | A-19, A-31 | Contractor role sees no client names/phones and no finance |
| A-34 | Auth screens (static), offline page, PWA install prompt | S-29, S-30 | A-09 | Offline page shown with network off in Playwright |

### Epic A5 — Acceptance

| ID | Task | Depends | Done when |
|---|---|---|---|
| A-35 | **Phase A acceptance**: full e2e run per role at 390/1440, RU/PT key coverage 100%, Lighthouse mobile on Hoje and Orders (LCP < 2.5 s on throttled 4G), phone-test checklist for the owner and the installer (`docs/acceptance/phase-a.md`), list of feedback → backlog | all A | Owner signs off the checklist (gate) |

---

## 4. Phase B — core

Order follows the gate: data and auth first, then the money path end to end (orders → quote → job → Pix → paid → review), then ops (Telegram, digest, backups), then migration and switch-off of ClickUp. Real credentials for Banco Inter / Telegram are needed only at B-25 and B-31; until then adapters run on mocks (owner puts values in local `.env`; variables listed in `.env.example`).

### Epic B1 — Platform

| ID | Task | Depends | Files | Done when |
|---|---|---|---|---|
| B-01 | Docker Compose (PostgreSQL, MinIO) for dev, `.env.example`, `npm run db:up` cross-platform | A-35 | `docker-compose.yml`, `.env.example`, `scripts/` | Works on Windows Docker Desktop; README section |
| B-02 | Drizzle setup, migrations pipeline, core schema part 1: users, roles/permissions, cities, stages, settings, files, audit_events | B-01 | `src/db/schema/*`, `drizzle/` | Migration up/down on a clean DB in CI |
| B-03 🔍 | Audit journal service: `audit_events` append-only, hash chain, masking, same-transaction helper; DB role cannot alter it | B-02 | `src/server/audit/*` | Integration tests (BACKEND §3.7, §8) |
| B-04 | Schema part 2: clients, leads, partners, services, price_steps, quotes, quote_items, orders, order_installers, jobs | B-02 | `src/db/schema/*` | Seed script loads the Phase A demo set into the DB |
| B-05 | Schema part 3: payments, pix_charges, unmatched_payments, ledger, payouts, pay_models, follow_ups, review_requests, cases, reviews, message_templates/queue, metric_events, tasks, objectives, key_results, checkins | B-04 | `src/db/schema/*` | Integration test inserts a full order lifecycle |
| B-06 | Replace demo selectors with a repository layer behind the same view-model interfaces (screens unchanged) | B-05 | `src/server/repos/*`, `src/features/*/data.ts` | Phase A e2e still green against the DB |
| B-07 | pg-boss setup, job runner, `job_runs` logging, timezone America/Sao_Paulo | B-02 | `src/server/jobs/*` | A sample scheduled job runs and logs |

### Epic B2 — Auth and permissions

| ID | Task | Depends | Done when |
|---|---|---|---|
| B-08 🔍 | Auth (Better Auth or Auth.js — decide in ADR), argon2id, sessions 12 h idle / 30 d max, login + reset screens wired | B-03 | e2e login; ADR `docs/adr/000x-auth.md` |
| B-09 🔍 | TOTP 2FA for owner and manager, devices list, remote sign-out, "new device" audit + notification hook | B-08 | e2e login + 2FA |
| B-10 🔍 | RBAC from `role_permissions` server-side on every route and action; role switcher removed outside demo | B-08 | Tests: each role denied on forbidden routes/actions |
| B-11 🔍 | Postgres RLS for installer rows and contractor aggregates + repository guards | B-10 | e2e: installer cannot see another installer's job (BACKEND §13) |
| B-12 | Users & permissions settings wired (invite, deactivate, matrix edit) | B-10 | Deactivated user loses access immediately |

### Epic B3 — Orders and the five priority features

| ID | Task | Depends | Done when |
|---|---|---|---|
| B-13 | Lead intake service: manual form, campaign-code parsing, phone dedupe, audit, "new lead" event | B-06, B-10 | Unit tests for parser and dedupe |
| B-14 | Pipeline actions server-side (status moves, refusal reason, paid override audited) | B-13 | Invariant 2 enforced and tested |
| B-15 🔍 | Quote engine server-side (price steps, B2B, modifiers, travel fee, target check, upsell suggestions) — money in centavos | B-05 | Unit tests cover all modifiers and rounding |
| B-16 | PDF quote (react-pdf, PT-BR, company data, 7-day validity) + signed link stored in MinIO | B-15 | PDF snapshot test |
| B-17 | Send to WhatsApp: wa.me link with PT-BR text + PDF link; `quotes.sent_at`; message log | B-16 | e2e quote → PDF → wa.me link (BACKEND §13) |
| B-18 | Follow-ups: +24 h / +72 h within working hours, auto-cancel on response, "To follow up today" queue | B-17, B-07 | Unit tests for timing across weekends |
| B-19 🔍 | Margin engine (BACKEND §4.5): live in quote, snapshot on close, nightly recompute | B-15 | Unit tests; owner-only visibility test |
| B-20 | Cases (complaints, warranty) with SLA | B-14 | SLA overdue flag tested |

### Epic B4 — Jobs, Pix, ledger

| ID | Task | Depends | Done when |
|---|---|---|---|
| B-21 | Job start/finish API + installer screens wired; photo upload to MinIO with EXIF strip; min after-photos setting | B-11 | e2e start → finish at 390 px |
| B-22 🔍 | Banco Inter adapter interface + mock (cob create, webhook payloads recorded) | B-05 | Contract tests with recorded payloads |
| B-23 🔍 | Pix immediate charge on Finish (txid rule, one active charge per order, QR on phone) | B-21, B-22 | Invariant 3 tested |
| B-24 🔍 | Pix webhook endpoint: validation, idempotency by `e2e_id`, txid matching, order paid / partially paid, ledger income, payout accrual, audit | B-23 | Tests: paid, duplicate, unknown txid, partial |
| B-25 🔍⏸ | Real Inter credentials and mTLS in staging (owner sets env vars and certificate path outside repo); reconcile job every 15 min; unmatched inbox screen wired | B-24, B-38 | One real R$ 1 Pix in staging confirmed end to end |
| B-26 | Review request: queued +2 h after payment, "Pedir avaliação" on the paid screen, status asked/received feeds the KR | B-24 | e2e job → Pix (mocked) → paid → review request |
| B-27 🔍 | Ledger CRUD with receipts, categories from ClickUp, P&L view wired | B-05, B-10 | Totals tested in centavos |

### Epic B5 — Goals, notifications, metrics

| ID | Task | Depends | Done when |
|---|---|---|---|
| B-28 | OKRs: objectives, KRs with metric binding (paid orders, reviews, conversion), scoring, check-ins | B-14, B-26 | KR values match order and review data |
| B-29 | Weekly tasks per person linked to KRs | B-28 | Monday board and Friday review screens wired |
| B-30 | Telegram adapter (grammY) + mock, bot token write-only setting, recipient deep-link linking, test message | B-07 | Mock mode logs messages; owner links his chat in staging |
| B-31 ⏸ | Real Telegram bot token in staging (owner creates bot, sets env var) | B-30, B-38 | Test message received |
| B-32 | Notification rules + outbox (instant/hourly/daily/weekly, quiet hours, urgent) | B-30 | Unit tests for scheduling and quiet hours |
| B-33 | Morning digest 07:00 (template, no LLM) | B-32, B-18, B-24 | Snapshot test of the message |
| B-34 | `metric_events` written from core flows + OMTM card on real data | B-14, B-24 | Funnel counts match orders |
| B-35 | wa.me message templates (PT-BR, variables) + mailing queue wired, consent rule | B-13 | Invariant 5 tested |

### Epic B6 — Operations, migration, go-live

| ID | Task | Depends | Done when |
|---|---|---|---|
| B-36 🔍 | Nightly full backup 03:00 + WAL archiving + encryption + offsite copy (adapter; provider choice ⏸) | B-38 | Backup run recorded; Telegram on failure |
| B-37 🔍 | Automated restore test (CI against sample dump + monthly job) + `RUNBOOK_RESTORE.md` rehearsal on a fresh VPS | B-36 | Restore rehearsed and timed (gate) |
| B-38 ⏸ | Staging + production on one VPS (Docker Compose, reverse proxy with TLS, GHCR images, deploy workflow); hosting choice approved by owner | B-08 | Staging reachable over HTTPS |
| B-39 | Daily journal file + Reports journal/backups screen wired | B-03, B-36 | CSV download matches DB |
| B-40 | ClickUp import dry-run: mapping of statuses and dropdowns, report of unmapped values | B-05 | Report reviewed by owner |
| B-41 ⏸ | ClickUp import apply on production (owner approves the dry-run report) | B-40, B-38 | Counts match ClickUp; spot check of 10 orders |
| B-42 | Phase B acceptance: checklist, demo, ClickUp read-only | all B | Gate met |

---

## 5. Phase C — Marketing and metrics (epics; tasks detailed before the phase starts)

| Epic | Scope | Notes |
|---|---|---|
| C1 Ad spend | Meta Marketing API + Google Ads API adapters (mock first), `ad_spend_daily`, campaigns and codes | ⏸ developer access / tokens; verify current API limits |
| C2 Website | GA4 Data API daily sessions + WhatsApp clicks, UTM conventions doc | ⏸ GA4 service account |
| C3 ManyChat | Webhook (BACKEND §21), bot conversations, step events, "talk to a person" alert | ⏸ ManyChat plan with webhooks — check cost |
| C4 Metrics engine | metric definitions, nightly `metric_values`, small-n rule, Metrics tabs wired, threshold rules + alerts | depends on B-34 |
| C5 AI visibility | Weekly 14-prompt check on 4 engines, runs table, card wired, readiness checklist | ⏸ API keys; cost cap |
| C6 Contractor panel & reports | Panel wired with RLS, report builder PDF/CSV | 🔍 permissions |

## 6. Phase D — Finance & Social · Phase E — Agents (epics)

| Epic | Scope | Notes |
|---|---|---|
| D1 Payroll 🔍 | Pay models (CLT fixed + bonus, PJ %), payouts due/paid with proof | config tables only |
| D2 Taxes 🔍 | MEI DAS, Simples Anexo III brackets, CLT employer costs; "estimate" labels | verify rates, mark UNVERIFIED |
| D3 Accountant package 🔍 | Monthly PDF + CSV, owner approval, SMTP send | ⏸ mailbox |
| D4 NFS-e | Status per order now; national API later | separate decision |
| D5 Social | Provider plugins: Meta, GBP, TikTok, YouTube; compose, schedule, stats | ⏸ app reviews (TikTok audit, GBP access) |
| E1 LLM gateway 🔍 | OpenAI-compatible gateway, connections + routing wired, cost caps, usage log | ⏸ keys in `.env` |
| E2 Installer chat | Pre-filter, deterministic chips, quotas, cheapest model | |
| E3 Planner | Monday plan, Friday review, on-demand reports, "Discuss the numbers" chat, drafts only | reads `v_*` views |
| E4 Worker | Hourly watch rules, reminders, anomaly explanations, experiment drafts | |
| E5 WhatsApp Cloud API ⏸ | Official adapter, templates, opt-in, inbound webhook | paid per message; never unofficial libraries |

---

## 7. Critical path and thread plan

```mermaid
flowchart LR
  A01[A-01 Scaffold] --> A02[A-02 Tokens] --> A03[A-03 i18n] --> A04[A-04 Demo seed] --> A05[A-05 Desktop shell] --> A06[A-06 Mobile + roles] --> A07[A-07 Blocks] --> A08[A-08 Chat]
  A06 --> A09[A-09 Phone test + PWA]
  A08 --> W1[Wave 1: A-10..A-14]
  W1 --> W2[Wave 2: A-15..A-21]
  W2 --> W3[Wave 3: A-22..A-34]
  W3 --> A35[A-35 Acceptance]
  A35 --> B[Phase B]
```

Note: A-02, A-03 and A-04 only depend on A-01 and touch different folders; they can run in parallel if the owner wants faster progress (`ASSUMPTION`: kept sequential, as the stage plan says "foundation sequentially").

**Alternative order to protect the sprint** (recommended, `ASSUMPTION`): Foundation → Wave 1 → phone test of Wave 1 → **Phase B epics B1–B4** (real orders, quote, Pix, follow-ups, reviews) → Waves 2–3 of the prototype interleaved with Phase B. Rationale: the five priority features move OKRs 1–3 during the sprint; prototype screens for Social, Partners, Mailing do not.

**Owner review load:** Phase A ≈ 35 PRs. Proposal: one review session per wave (≤ 5–13 PRs), each PR ≤ ~400 changed lines excluding generated files and screenshots.

---

## 8. Assumptions (reconcile with `00_questions.md`)

| # | Assumption | Impact if wrong |
|---|---|---|
| R1 | Phases A and B are broken into ≤ 1-day tasks; C–E stay at epic level until their phase starts | Re-planning effort before C |
| R2 | Wave 1 = sprint screens (Orders, Quote, installer, Goals) | Order of waves changes |
| R3 | Phone testing over home Wi-Fi first (00_questions Q10 default A); Cloudflare Pages + Access only after approval | Testing works only at home until a preview host is approved |
| R4 | i18n messages split per namespace to avoid parallel PR conflicts | Merge conflicts in one big JSON |
| R5 | Folder structure in §1 until `05_architecture.md` / `CLAUDE.md` fix it | Paths in "Files" shift |
| R6 | Auth library decided in an ADR at B-08 (Better Auth preferred, smaller setup) | — |
| R7 | Real credentials enter only at B-25 (Inter) and B-31 (Telegram), via local `.env` and staging env | Mock-only longer |
| R8 | Backup offsite provider and VPS provider are owner decisions (⏸) at B-36/B-38 | Phase B gate slips |
| R9 | The alternative order in §7 is preferred over "all of A before B" | Sprint gets no tool support until Phase B |
