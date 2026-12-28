# 06 — Roadmap: phases A–E → epics → tasks

> **Кратко (RU).** Роадмап от прототипа до агентов. Фаза A и фаза B разбиты на задачи не больше одного дня для агента: у каждой есть зависимости, файлы и как проверить. Фазы C–E пока на уровне эпиков, детализирую их перед стартом каждой фазы.
> Фаза A делится на два среза (твой ответ на Q1). A1: фундамент и экраны с макетами (Цели, Заказы + Смета, телефон мастера, Маркетинг, Метрики), затем проверка на телефоне. A2: остальные разделы. Экраны идут по 3 параллельных треда.
> Сроков нет, порядок строго A → B → C → D → E. Всё работает локально (D:\PRUMO, Docker), VPS в Бразилии и домен — в конце фазы B. ClickUp не переносим.
> Узкое место — твоё ревью: в фазе A около 36 PR. Предлагаю ревьюить пачками по эпику, а не по одному.
> Задачи про деньги, права, авторизацию, Pix, вебхуки, зарплату, налоги и бэкапы помечены 🔍: после них отдельный тред проверяет PR по `BACKEND.md`.
> Допущения помечены `ASSUMPTION` и сведены в раздел 8; они согласованы с вариантами по умолчанию в `00_questions.md` (ответы получены 07/12: Q1 — A1 и A2, Q2 — без привязки к сроку, Q4 — язык запоминается у пользователя, Q10 — тест по Wi-Fi, Q11 — локально, Q12 — без ClickUp).
> Экраны и их ID (S-xx) описаны в `03_screens.md`.
> 15/12: в фазу B добавлены задачи B-41a и B-41b — слой данных для ИИ-агента (сводные таблицы `v_*` и метрики по всем разделам, только чтение, права ролей действуют). Таблицы для рекламы, трафика, соцсетей, налогов, расходов на ИИ и состояния сервера строят эпики C–E вместе с их данными.

Status: **approved by the owner on 07/12/2026** ("Ок. Продолжаем"). Stage 2 (Phase A) may start with A-01.
Phase A accepted and the Phase B plan (`docs/plans/phase-b.md`) approved by the owner on 15/12/2026 ("Можешь начинать работу"). Phase B starts with B-01.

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
| **A** Clickable prototype | Slice A1 (A-01…A-18): foundation + screens with mockups; slice A2 (A-19…A-36): all remaining screens and roles. RU + PT-BR, mobile + desktop, demo data, no backend | 36 | A1: owner and installer tried it on their phones (A-18). Phase A: full checklist signed (A-36) |
| **B** Core | DB, auth/RBAC, Orders, Goals, Jobs, Ledger, Inter Pix, wa.me, Telegram, 5 priority features, journal, backups, agent data layer, partner commissions, in-app updates, server health; install runbook rehearsed on a clean machine, money-path review, launch OKRs; production VPS in Brazil at the end | 49 | Full order lifecycle works end to end (locally on mocks, then one real Pix on the VPS); restore from backup rehearsed; install runbook rehearsed on a clean machine; money-path review closed. No ClickUp migration (owner, Q12) |
| **C** Marketing & metrics | GA4, Meta/Google Ads spend, attribution, ManyChat, AI visibility, Metrics, contractor panel, reports | 30 (`docs/plans/phase-c.md`) | CAC per channel calculated automatically |
| **D** Finance & Social | Payroll, taxes, accountant package, social publishing and stats | ~20 (epics) | First accountant package sent from the panel |
| **E** Agents | Planner, Worker, anomaly explanations, experiment drafts, WhatsApp Cloud API | ~15 (epics) | Starts after 4–6 weeks of real data |

**No deadline** (owner, Q2): the dashboard is finished first and connected to the live business later. Phases run in order A → B → C → D → E; the sprint OKRs only shape the demo data and the metrics. Everything runs locally on the owner's PC (`D:\PRUMO`, PostgreSQL and S3 file storage in Docker Compose) until the production VPS in Brazil is set up in B-38.

---

## 3. Phase A — clickable prototype

Parallelism: A-01…A-09 run **sequentially** in one thread each (they touch the shell and shared files). From A-10 on, at most **3 screen threads at a time**; each screen owns its `src/features/<section>/` folder and its own i18n namespace file to avoid merge conflicts (`ASSUMPTION`: messages split per namespace, `src/i18n/messages/<locale>/<namespace>.json`).

### Slice A1 · Epic A1 — Foundation (sequential)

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

### Slice A1 · Epic A2 — Screens with mockups: Goals, Orders + Quote, installer phone (≤ 3 parallel threads)

| ID | Task | Screens | Depends | Files | Done when |
|---|---|---|---|---|---|
| A-10 | **Orders pipeline**: KPI strip, tabs shell, 6-column pipeline, order cards, client drawer, move-card flow with refusal reason and paid-override confirm; mobile column selector | S-04 | A-07, A-08 | `src/features/orders/*`, `src/app/(shell)/orders/page.tsx` | Matches `Market.dc.html` at 1440; mobile per 03 §S-04; plain view = table |
| A-11 | **Quote calculator**: items, price step chip, modifiers, travel fee, total vs R$ 750 warning, upsell chips that recalc, PT-BR message, follow-up toggle, owner-only margin card, static PDF preview page | S-10 | A-07 | `src/features/quote/*`, `src/lib/money.ts` | Matches `Quote.dc.html`; unit tests for the calc in integer centavos (reused in B-15); manager role hides margin |
| A-12 | **Installer Hoje + job flow**: route list, current job card, checklist, Iniciar → Finalizar (photo stubs) → Pix QR → "Simular pagamento" → Pago → Pedir avaliação; monthly target strip; states incl. Pix error | S-26 | A-06, A-07 | `src/app/m/*`, `src/features/installer/*` | Matches `Workshop.dc.html`; tap targets ≥ 48 px; full flow in e2e at 390 px |
| A-13 | **Goals home**: sprint card with launch conditions, finance week, 4 objectives with KRs, tasks of the week per person, check-in sheet, Planner draft button | S-01 | A-07, A-08 | `src/features/goals/*` | Matches `Main.dc.html`; mobile order per spec |
| A-14 | **Installer chat + Agenda / Estoque / Perfil**: work-only chat sheet with chips, refusal, quota line; three tabs | S-27, S-28 | A-12 | `src/features/installer/*` | Chips answer from the seed without "LLM"; off-topic → fixed refusal; quota counter decrements |

### Slice A1 · Epic A3 — Marketing and Metrics

| ID | Task | Screens | Depends | Files | Done when |
|---|---|---|---|---|---|
| A-15 | Marketing — city card, GA4 card, events feed, Channels/Campaigns/Social tabs | S-16 | A-07 | `src/features/marketing/*` | Matches `Billboard.dc.html`; events open their records |
| A-16 | Metrics — OMTM hero with trend chart, alerts, funnel, leading indicators, channels table, period selector | S-17 (main tab) | A-07 | `src/features/metrics/*` | Matches `Metrics.dc.html` main area; chart has a table equivalent in plain view |
| A-17 | Metrics — AI visibility card, experiment of the week, unit economics, data freshness strip, other tabs (Каналы, Юнит-экономика, Тревоги и пороги, Эксперименты) | S-17 | A-16 | `src/features/metrics/*` | Every tab renders with seed data; threshold edit sheet works locally |

### Slice A1 · Epic A4 — Check A1 on the phone

| ID | Task | Screens | Depends | Files | Done when |
|---|---|---|---|---|---|
| A-18 | **Slice A1 check**: e2e per role for A1 screens at 390/1440, RU/PT key coverage for A1, phone-test checklist (`docs/acceptance/phase-a1.md`) for the owner and the installer (both RU; PT checked via the switch), feedback → backlog | — | A-09…A-17 | `docs/acceptance/phase-a1.md`, `tests/e2e/*` | Owner tried A1 on both phones over home Wi-Fi and listed fixes |

### Slice A2 · Epic A5 — Remaining Orders tabs and Jobs desktop

| ID | Task | Screens | Depends | Done when |
|---|---|---|---|---|
| A-19 | Orders → New lead sheet (campaign code parsing from pasted wa.me text, phone dedupe hint) + To follow up today tab | S-08, S-09 | A-10 | New lead appears in the pipeline; follow-up "Открыть WhatsApp" marks the item |
| A-20 | Orders → Clients table + segments builder + LGPD export/delete confirms | S-05 | A-10 | Segment count excludes non-consented clients and shows how many |
| A-21 | Orders → Cases + Price test | S-06, S-07 | A-10 | Overdue SLA red; price-step table greys small n |
| A-22a | Jobs → schedule week grid / day list + job detail (reschedule, reassign) — split from A-22, bigger than a day | S-11, S-12 | A-07 | Load "13 из 18" consistent with Metrics |
| A-22b | Jobs → stock & tools (consumables with low-stock rows, tools issued/returned, "Выдать" / "Вернуть" sheet) | S-13 | A-22a | Low-stock rows amber; stock agrees with the installer app |

### Slice A2 · Epic A6 — Finance, Reports, Settings, Team, Partners, Mailing, Social, Planner screens, contractor and accountant views

| ID | Task | Screens | Depends | Done when |
|---|---|---|---|---|
| A-23 | Finance — Сводка, Операции (ledger + add entry with receipt stub), P&L | S-14 | A-07 | Numbers agree with Goals and top bar |
| A-24a | Finance — Выплаты (payouts: person, period, accrued, due/paid, proof; owner marks paid → ledger expense), Налоги (MEI regime, DAS schedule, revenue ceiling, every figure "оценка") — split from A-24, bigger than a day | S-14 | A-23 | Payout agrees with the installer app (R$ 2.420, 05/01); accountant cannot mark paid |
| A-24b | Finance — Pix без заказа, Пакет бухгалтеру; accountant read-only mode | S-14 | A-24a | Accountant role cannot edit; export buttons produce demo CSV |
| A-25a | Reports → journal and backups (backup cards, journal with combined filters, read-only record view, CSV of the day) — split from A-25, bigger than a day | S-21 | A-07 | Matches `Log.dc.html`; filters combine |
| A-25b | Reports → report builder (static) + AI usage | S-22, S-23 | A-25a | Builder previews a table and exports; AI usage shows month total vs daily cap |
| A-26 | Settings — tabs shell + ИИ и уведомления (AI connections, routing, Telegram, notification rules) | S-24 | A-07 | Matches `Settings.dc.html`; key fields write-only (masked after save) |
| A-27 | Settings — Сервер и обновления + Резервные копии (update flow simulated step by step) | S-24 | A-26 | Matches `Server.dc.html`; "Установить" plays the 5 steps |
| A-28a | Settings — Компания (target average ticket, quote modifiers and validity, travel fee and cost per city editable; legal data, cities, stages and launch rule, price list, price steps, statuses, working hours, tax regime and pay model shown) — split from A-28, bigger than a day | S-24 | A-26 | Changing target ticket R$ 750 updates the quote warning (shared settings state) |
| A-28b | Settings — Пользователи и права (matrix), Интеграции (adapter rows with env var names, no secret fields) | S-24 | A-28a | Matrix matches `src/lib/permissions.ts`; no secret field anywhere |
| A-29 | Team — list + person card (grade, skills matrix, target, stats, pay model, tools) | S-15 | A-07 | Rankings hidden by default |
| A-30 | Partners — table + partner card | S-19 | A-07 | KR "2 / 5" agrees with Goals |
| A-31 | Mailing — templates, queue with one-by-one bulk mode, send log, consent rule | S-20 | A-20 | Non-consented clients never enter the queue |
| A-32 | Social — calendar, composer with per-network warnings, stats, connected accounts | S-18 | A-07 | TikTok/GBP warnings shown |
| A-33 | Goals — Planner plan draft (approve/edit/reject) + Friday review | S-02, S-03 | A-13 | Approved draft tasks appear on Goals |
| A-34a | Contractor panel for the ad contractor (KPI strip, own campaigns, own tasks, own report CSV; owner preview from Marketing) — split from A-34, the Social part waits for A-32 | S-25 | A-15 | Contractor role sees no client names/phones and no finance; another contractor's panel returns nothing |
| A-34b | Content-contractor Social view (own posts in the Social calendar and in the contractor panel; owner picks which contractor to preview) — built | S-25, S-18 | A-34a, A-32 | Content contractor sees only own posts, no client or finance data |
| A-35 | Auth screens (static), offline page, PWA install prompt | S-29, S-30 | A-09 | Offline page shown with network off in Playwright |

### Epic A7 — Phase A acceptance

| ID | Task | Depends | Done when |
|---|---|---|---|
| A-36 | **Phase A acceptance**: full e2e run per role at 390/1440, RU/PT key coverage 100%, Lighthouse mobile on Hoje and Orders (LCP < 2.5 s on throttled 4G), phone-test checklist for the owner and the installer (`docs/acceptance/phase-a.md`), list of feedback → backlog | all A | Owner signs off the checklist (gate) |

---

## 4. Phase B — core

Order: data and auth first, then the money path end to end (orders → quote → job → Pix → paid → review), then ops (Telegram, digest, backups), then the production VPS. Everything before B-38 runs locally. B-41a/b (agent data layer) are numbered last so earlier IDs stay stable; they run after B-11 and B-27. Views whose source tables arrive in Phases C–E (ad spend, web traffic, social, taxes, AI spend, server health) are built by the epic that adds those tables, as the column "Built in" of BACKEND §11.1 says. Adapters run on mocks until credentials exist: the Telegram bot works locally with long polling (B-31); Banco Inter needs a public HTTPS endpoint with mTLS, so the real Pix test waits for the VPS (B-25). The owner puts real values in the local or server `.env`; variables are listed in `.env.example`. No ClickUp import (owner, Q12): Appendix A only informs enums and categories.

**Stubs until the real accounts exist (owner, 15/12/2026).** The company has no domain and no Banco Inter PJ account yet. Until it does: Pix runs only through the Inter mock adapter (B-22), selected by configuration; the public address comes from an environment variable (e.g. `APP_BASE_URL`, `localhost` by default), never hard-coded; e-mail runs on the SMTP mock. B-25 (real Inter), B-38 (domain, TLS) and the real-Pix part of the B-40 gate wait until the owner opens the account and picks the domain; then they are connected and tested.

**Approved dependencies for Phase B (owner, 15/12/2026), all free and open source:** `drizzle-orm`, `drizzle-kit`, `pg`, `pg-boss`, `better-auth` (confirmed in the B-08 ADR), `@node-rs/argon2`, `otplib`, `uqr` (owner, 15/12/2026, B-09a), `zod`, `@react-pdf/renderer`, `grammy`, `sharp`, `pino`, `@aws-sdk/client-s3`; in Docker images: `wal-g`, `age`, `rclone`, Caddy. Anything else still needs the owner first.

### Epic B1 — Platform

| ID | Task | Depends | Files | Done when |
|---|---|---|---|---|
| B-01 | Docker Compose (PostgreSQL, S3 file storage: SeaweedFS, ADR 0004) for dev, `.env.example`, `npm run db:up` cross-platform | A-36 | `docker-compose.yml`, `.env.example`, `scripts/` | Works on Windows Docker Desktop; README section |
| B-02 | Drizzle setup, migrations pipeline, core schema part 1: users, roles/permissions, cities, stages, settings, files, audit_events | B-01 | `src/db/schema/*`, `drizzle/` | Migrations up on a clean DB in CI, a second run changes nothing (forward-only, no down migrations: `docs/plans/phase-b.md`) |
| B-03 🔍 | Audit journal service: `audit_events` append-only, hash chain, masking, same-transaction helper; DB role cannot alter it | B-02 | `src/server/audit/*` | Integration tests (BACKEND §3.7, §8) |
| B-04 | Schema part 2: clients, leads, partners, services, price_steps, quotes, quote_items, orders, order_installers, jobs | B-02 | `src/db/schema/*` | Seed script loads the Phase A demo set into the DB |
| B-05 | Schema part 3: payments, pix_charges, unmatched_payments, ledger, payouts, pay_models, follow_ups, review_requests, cases, reviews, message_templates/queue, metric_events, tasks, objectives, key_results, checkins, inventory_items, stock_movements, tool_assignments | B-04 | `src/db/schema/*` | Integration test inserts a full order lifecycle |
| B-06 | Replace demo selectors with a repository layer behind the same view-model interfaces (screens unchanged) | B-05 | `src/server/repos/*`, `src/features/*/data.ts` | Phase A e2e still green against the DB |
| B-07 | pg-boss setup, job runner, `job_runs` logging, timezone America/Sao_Paulo | B-02 | `src/server/jobs/*` | A sample scheduled job runs and logs |
| B-41a 🔍 | Agent data layer, part 1: view registry with role scope; `run_sql_readonly` (one SELECT, registered views only, read-only DB role, requester's role applied through the repository filter and RLS, invariant 6); `query_metrics` for the metrics the Phase B data supports; sales and operations views from BACKEND §11.1: `v_leads`, `v_follow_ups`, `v_clients_agg`, `v_orders`, `v_quotes`, `v_price_test`, `v_partners`, `v_okr_progress`, `v_tasks`, `v_schedule`, `v_worker_stats`, `v_cases`, `v_reviews`, `v_broadcasts`, `v_stock`, `v_tools`, `v_files` | B-05, B-11 | `src/server/reporting/*`, `drizzle/` (view migrations), `tests/integration/reporting/*` | Each view has a test on the B-04 seed data and a role-access test (owner, manager, installer, contractor, accountant); no view exposes client phones, file keys or links; a non-SELECT query or an unregistered view is refused |
| B-41b 🔍 | Agent data layer, part 2: money and owner-only views from BACKEND §11.1: `v_payments`, `v_unmatched_payments`, `v_expenses`, `v_pnl`, `v_payroll`, `v_audit`, `v_backups`, plus the money metrics of `query_metrics` (`revenue`, `gross_margin`, `net_profit`, `avg_ticket`) | B-41a, B-27 | same | As B-41a; payroll, P&L, journal and backups views denied to every role but the owner; money in centavos, totals match the ledger and the P&L screen |

### Epic B2 — Auth and permissions

| ID | Task | Depends | Done when |
|---|---|---|---|
| B-08 🔍 | Auth (Better Auth or Auth.js — decide in ADR), argon2id, sessions 12 h idle / 30 d max, login + reset screens wired | B-03 | e2e login; ADR `docs/adr/000x-auth.md` |
| B-09 🔍 | TOTP 2FA (Google Authenticator) for **every** role (owner decision 13/12/2026): enrolment at first sign-in, backup codes, attempt limit, devices list, remote sign-out, sign-out of all devices on password change, owner resets a person's 2FA with audit, owner-lost-phone procedure, "new device" audit + notification hook | B-08 | e2e login + 2FA |
| B-10 🔍 | RBAC from `role_permissions` server-side on every route and action; role switcher removed outside demo | B-08 | Tests: each role denied on forbidden routes/actions |
| B-11 🔍 | Postgres RLS for installer rows and contractor aggregates + repository guards | B-10 | e2e: installer cannot see another installer's job (BACKEND §13) |
| B-12 | Users & permissions settings wired (invite, deactivate, matrix edit; from B-09b: owner's «Сбросить 2FA» button with audit and staff devices with remote sign-out) | B-10 | Deactivated user loses access immediately |

### Epic B3 — Orders and the five priority features

| ID | Task | Depends | Done when |
|---|---|---|---|
| B-13 | Lead intake service: manual form, campaign-code parsing, phone dedupe, audit, "new lead" event | B-06, B-10 | Unit tests for parser and dedupe |
| B-14 | Pipeline actions server-side (status moves, refusal reason, paid override audited) | B-13 | Invariant 2 enforced and tested |
| B-15 🔍 | Quote engine server-side (price steps, B2B, modifiers, travel fee, target check, upsell suggestions) — money in centavos | B-05 | Unit tests cover all modifiers and rounding |
| B-16 | PDF quote (react-pdf, PT-BR, company data, 7-day validity) + signed link stored in the S3 file storage | B-15 | PDF snapshot test |
| B-17 | Send to WhatsApp: wa.me link with PT-BR text + PDF link; `quotes.sent_at`; message log | B-16 | e2e quote → PDF → wa.me link (BACKEND §13) |
| B-18 | Follow-ups: +24 h / +72 h within working hours, auto-cancel on response, "To follow up today" queue | B-17, B-07 | Unit tests for timing across weekends |
| B-19 🔍 | Margin engine (BACKEND §4.5): live in quote, snapshot on close, nightly recompute | B-15 | Unit tests; owner-only visibility test |
| B-20 | Cases (complaints, warranty) with SLA | B-14 | SLA overdue flag tested |

### Epic B4 — Jobs, Pix, ledger

| ID | Task | Depends | Done when |
|---|---|---|---|
| B-21 | Job start/finish API + installer screens wired; photo upload to the S3 file storage with EXIF strip; min after-photos setting | B-11 | e2e start → finish at 390 px |
| B-22 🔍 | Banco Inter adapter interface + mock (cob create, webhook payloads recorded) | B-05 | Contract tests with recorded payloads |
| B-23 🔍 | Pix immediate charge on Finish (txid rule, one active charge per order, QR on phone) | B-21, B-22 | Invariant 3 tested |
| B-24 🔍 | Pix webhook endpoint: validation, idempotency by `e2e_id`, txid matching, order paid / partially paid, ledger income, payout accrual, audit | B-23 | Tests: paid, duplicate, unknown txid, partial |
| B-25 🔍⏸ | Reconcile job every 15 min + unmatched inbox screen wired (mock); then, on the VPS, real Inter credentials and mTLS (owner sets env vars and certificate path outside the repo) | B-24, B-38 | One real R$ 1 Pix in staging confirmed end to end |
| B-26 | Review request: queued +2 h after payment, "Pedir avaliação" on the paid screen, status asked/received feeds the KR | B-24 | e2e job → Pix (mocked) → paid → review request |
| B-27 🔍 | Ledger CRUD with receipts, categories from PLANNER_DEV Appendix A, P&L view wired | B-05, B-10 | Totals tested in centavos |

### Epic B5 — Goals, notifications, metrics

| ID | Task | Depends | Done when |
|---|---|---|---|
| B-28 | OKRs: objectives, KRs with metric binding (paid orders, reviews, conversion), scoring, check-ins | B-14, B-26 | KR values match order and review data |
| B-29 | Weekly tasks per person linked to KRs | B-28 | Monday board and Friday review screens wired |
| B-30 | Telegram adapter (grammY) + mock, bot token write-only setting, recipient deep-link linking, test message | B-07 | Mock mode logs messages; deep-link linking tested with the mock |
| B-31 ⏸ | Real Telegram bot token on the local machine (owner creates the bot, sets the env var; long polling, no public URL needed) | B-30 | Test message received |
| B-32 | Notification rules + outbox (instant/hourly/daily/weekly, quiet hours, urgent) | B-30 | Unit tests for scheduling and quiet hours |
| B-33 | Morning digest 07:00 (template, no LLM) | B-32, B-18, B-24 | Snapshot test of the message |
| B-34 | `metric_events` written from core flows + OMTM card on real data | B-14, B-24 | Funnel counts match orders |
| B-35 | wa.me message templates (PT-BR, variables) + mailing queue wired, consent rule | B-13 | Invariant 5 tested |

### Epic B6 — Operations and production

| ID | Task | Depends | Done when |
|---|---|---|---|
| B-36 🔍 | Nightly full backup 03:00 + WAL archiving + encryption, local target first; offsite copy adapter (provider choice ⏸ at B-38) | B-01, B-07 | Backup run recorded; Telegram on failure |
| B-37 🔍 | Automated restore test (CI against sample dump + monthly job) + `RUNBOOK_RESTORE.md` rehearsal on a clean Docker host (repeated on the VPS after B-38) | B-36 | Restore rehearsed and timed (gate) |
| B-38 ⏸ | Production VPS in Brazil (owner buys it; `05_architecture.md` compares options) + domain: Docker Compose, reverse proxy with TLS, GHCR images, deploy workflow, offsite backup target | B-37, B-46, B-47 | Panel reachable over HTTPS on the owner's domain; backups run there |
| B-39 | Daily journal file + Reports journal/backups screen wired | B-03, B-36 | CSV download matches DB |
| B-40 | Phase B acceptance: checklist, demo on the VPS, one real Pix end to end | all B | Gate met |

### Epic B7 — Added with the Phase B plan (15/12/2026)

In `docs/BACKEND.md` but missing from the first roadmap. Order and waves: `docs/plans/phase-b.md`.

| ID | Task | Depends | Done when |
|---|---|---|---|
| B-42 🔍 | Partner commissions: accrual on a paid order, payout, audit on partner terms, server-side checks (A-30 review) | B-05, B-24 | Commission tests in centavos; terms change audited |
| B-43 🔍 | Updater agent (BACKEND §18): host service on a Unix socket (`check`, `install`, `rollback`, `reboot`, `health`), install stops if the backup or image digest check fails, owner re-enters password + 2FA; Settings → Server and updates wired; `RUNBOOK_UPDATE.md` | B-38 | Install and automatic rollback rehearsed on the VPS |
| B-44 | Server health (BACKEND §19): host metrics every minute into `server_metrics`, Settings → Server wired, alert rules, free external uptime monitor on `/health`; source for the server-health agent view (BACKEND §11.1) | B-07, B-32 | Alerts fire in a test; external monitor reports a stopped server |

### Epic B8 — Go-live safety (owner, 15/12/2026)

The owner asked for a complete guide to install the panel on the server and connect it to the domain, and stressed that the panel will run real money, staff pay and client finances, with no room for errors. These three tasks come last in Phase B, before the VPS goes live (B-38b).

| ID | Task | Depends | Done when |
|---|---|---|---|
| B-45 🔍 | Install runbook for a non-sysadmin on Windows 11: `docs/RUNBOOK_INSTALL.md` (English) and `docs/RUNBOOK_INSTALL.ru.md` (Russian, same steps, kept in sync). Covers renting the VPS; first SSH from Windows (built-in OpenSSH, key pair); OS updates and hardening (non-root user, SSH keys only, firewall open only on 22/80/443, automatic security updates, fail2ban); Docker; `.env` and secrets (where each value comes from, file permissions, never in the repo, a copy in the owner's password manager); domain DNS (A/AAAA records at Registro.br or the subdomain's DNS, how to check propagation); HTTPS through Caddy; first owner account with 2FA through a one-time `owner:create` command (no default password); offsite backups (B2) and the first restore test; updates (links `RUNBOOK_UPDATE.md`); a troubleshooting table (symptom → check → fix); go-live checklist and how to roll back. Every command copy-paste ready, with the expected output shown | B-09, B-37, B-38a | A reader with no server experience can follow it without asking; every command in it runs in B-46 |
| B-46 🔍 | Runbook rehearsal on a clean machine, free: a CI workflow on a fresh GitHub-hosted Ubuntu 24.04 runner follows `RUNBOOK_INSTALL.md` in order (steps that would cut the runner's own access, such as firewall and SSH settings, run in a throwaway systemd container and are checked there), pulls the GHCR images, starts the production stack on a test domain with Caddy's internal certificate authority, creates the owner with 2FA, signs in (Playwright), takes a backup to a local S3 target, restores it into a second clean database and compares row counts, money totals and the audit hash chain. Runs on every change to the runbook or production files and weekly. Optional dry run by the owner on a free local VM (Hyper-V on Windows 11). A paid test server only with the owner's yes | B-45, B-44 | Rehearsal green twice in a row; timings written in the runbook; every gap found is fixed in the runbook |
| B-47 🔍 | Money path end-to-end review before go-live: a separate review reads all money code against BACKEND.md §2–§4 and §6–§8: quote → order → job finish → Pix charge → webhook → paid, partially paid, unmatched → ledger income → payout accrual → partner commission → P&L, reports, CSV exports and the agent money views. Checks every invariant, centavos and rounding, idempotency and retries, an audit entry for every money change, role and RLS limits. Adds one e2e test over the whole path on the Inter mock, with expected totals worked out by hand in a fixture. Findings in `docs/reviews/money-path-b.md`; every blocker fixed in its own PR before B-38b. Payroll and taxes come in Phase D, so the review is repeated with them before the Phase D gate (D1) | B-24, B-25a, B-27, B-41b, B-42 | Review document with no open blockers; full-path e2e green; totals match the hand-worked fixture |

### Epic B9 — First steps as OKRs (owner, 23/12/2026)

The owner asked for a page, and the same plan in the project files, with the first steps of the launch as OKRs: global objectives and key results only, measurable, with done marks and progress. The plan is `docs/OKR.md` (Russian: `docs/OKR.ru.md`). It reuses the tables and services of B-28 (`sprints`, `objectives`, `key_results`, `checkins`); the weekly tasks on Goals stay as they are.

| ID | Task | Depends | Done when |
|---|---|---|---|
| B-51a | The plan: preparation sprint and the 60-day sprint, each key result with a target, a unit and the way it is counted (`docs/OKR.md`, `docs/OKR.ru.md`) | — | The owner has corrected or accepted the targets marked «proposal» |
| B-51b | Sprints, objectives and key results created and edited in the panel by the owner, each change journalled; the plan of B-51a loaded once into an installation that has no sprint. Today a clean installation has no OKRs and «Создать спринт» on Goals only shows a message | B-51a, B-28b | A clean database gets both sprints from the panel; every other role is refused on the server; the preparation sprint never opens the launch of new cities |
| B-51c | Page «Первые шаги»: both sprints with their objectives and key results, target, done mark or number, progress per objective and per sprint; key results that wait for a third party shown as «later», outside the score | B-51b | RU and PT-BR at 390 and 1440 px; a mark made here shows on Goals and the other way round |

### Epic H — Home and the AI chat (owner, 28/12/2026)

The owner asked for a «Домой» button left of Goals with everything he needs in front of him, and a chat with an AI inside the web interface that answers questions about every metric. The chat moves E1 and the chat part of E3 forward; the rest of E3 stays in Phase E.

| ID | Task | Depends | Done when |
|---|---|---|---|
| H-01 🔍 | Home: the button first in the dock and the phone's bottom bar, the summary per role (docs/03_screens.md S-00), first page of the owner and a manager | B-10, B-11 | A manager gets no money figure from the server; every figure equals the one in its section |
| H-02 🔍 | AI gateway (E1, server): `ai_connections` of C-25 extended for chat models (provider from a fixed list, daily cost cap, test result), `ai_routes` with a fallback, one interface with tools and token counts for `openai_chat` (Kimi, DeepSeek), `openai_responses` and `anthropic_messages`; cost reserved before each call and kept per person and day (`ai_usage_daily`, `v_ai_usage`); a stand-in provider answers in development and CI | C-25 (#251) | Tests on recorded answers of all three types; a call past the cap is never sent; no key in any answer or log |
| H-03 🔍 | Settings → «Модели ИИ» on the database: write-only key, model, prices, cap in R$, «Проверить соединение», which model serves the chat and its fallback (BACKEND §16.1) | H-02 | Owner only; the key is shown as its last four characters |
| H-04 🔍 | Chat on the server: `ai_conversations` and `ai_messages`, so the history survives a change of model; tools `query_metrics` and `run_sql_readonly` with the person's role; every answer names its source and period; no write of any kind | H-02, B-41a/b | A manager's question about profit is refused; personal data rules below tested on what is really sent |
| H-05 | Chat screens: on Home and in the «Обсудить цифры» panel of every section, with past conversations, sources, follow-up questions and today's cost; the canned answers go | H-01, H-04 | Works at 390 and 1440 px in RU and PT-BR on the stand-in; without a key it says so |
| H-06 | Comparison of models: 30 questions about the metrics with answers worked out by hand on the demo set; a command runs them on any connection and prints right answers, cost and time per model | H-04 | Runs on the stand-in; the real run (Kimi K3.1 Pro against Claude Sonnet 5.6) waits for the owner's keys ⏸ |

H-02 to H-06 are a proposal until the owner accepts the split. **What may reach an outside provider (H-04):** the question, the last messages of the conversation, and the rows the tools return for it. The views already hold no phones, e-mails, addresses or file links; the chat also leaves out `v_broadcasts` (client names) and `v_audit`, replaces people's names by «Мастер 1» and puts them back on our server, and hides phone numbers, e-mails and CPF typed into a question before it is sent.

---

## 5. Phase C — Marketing and metrics

Tasks C-01…C-28, waves, external services and the owner's decisions: `docs/plans/phase-c.md` (approved by the owner on 27/12/2026). The epics below stay as the summary.

| Epic | Scope | Notes |
|---|---|---|
| C1 Ad spend | Meta Marketing API + Google Ads API adapters (mock first), `ad_spend_daily`, campaigns and codes | ⏸ developer access / tokens; verify current API limits |
| C2 Website | GA4 Data API daily sessions + WhatsApp clicks, UTM conventions doc | ⏸ GA4 service account |
| C3 ManyChat | Webhook (BACKEND §21), bot conversations, step events, "talk to a person" alert | ⏸ ManyChat plan with webhooks — check cost |
| C4 Metrics engine | metric definitions, nightly `metric_values`, small-n rule, Metrics tabs wired, threshold rules + alerts | depends on B-34 |
| C5 AI visibility | Weekly 14-prompt check on 4 engines, runs table, card wired, readiness checklist | ⏸ API keys; cost cap |
| C6 Contractor panel & reports | Panel wired with RLS, report builder PDF/CSV | 🔍 permissions |
| C7 Measurements (owner, 21/12/2026) | "Замеры" screen on each order: fields by job type (curtains and blinds, TV mount, furniture assembly), photos with annotations, who measured and when; stored per client and order in the CRM and kept with the order's history, so every job has its measurements on record; installer, manager and owner see them by role (RLS as B-11). Flow (owner, 21/12/2026): on the job card the installer taps «У клиента» on meeting the client (arrival time saved; reuses the B-21a job start step), then «Произвести замеры», which opens the measurement form for that order; the form focuses each field in turn so the REEKON laser tape (T1, T1R) fills it through its Bluetooth keyboard mode, with the field's label, a photo and who/when; saved to the client and order. No SDK, no paid service. Sending a measurement straight from the tape without focusing a field needs the native app (later options below) | 🔍 permissions; works in the PWA on iPhone and Android |

Later options, not scheduled (owner, 21/12/2026):

- **Import from BOLDR (REEKON):** measurements exported from the BOLDR app as files, or pulled through the BOLDR MAX API / MCP into the order's "Замеры". ⏸ BOLDR MAX price and API details are not published; confirm with REEKON before planning. Works only with REEKON tapes.
- **REEKON Bluetooth SDK:** a measurement goes straight into the app without the keyboard mode; needs the native app below.
- **Native iOS and Android app:** a Capacitor wrapper around the same panel (the PWA stays the main app), when the team needs push notifications or Bluetooth on the phone. ⏸ Apple Developer Program $99/year, Google Play $25 once; prices to re-check when started.

## 6. Phase D — Finance & Social · Phase E — Agents (epics)

| Epic | Scope | Notes |
|---|---|---|
| D1 Payroll 🔍 | Pay models (CLT fixed + bonus, PJ %), payouts due/paid with proof; money-path review (B-47) repeated with payroll and taxes before the Phase D gate | config tables only |
| D2 Taxes 🔍 | MEI DAS, Simples Anexo III brackets, CLT employer costs; "estimate" labels | verify rates, mark UNVERIFIED |
| D3 Accountant package 🔍 | Monthly PDF + CSV, owner approval, SMTP send | ⏸ mailbox |
| D4 NFS-e | Status per order now; national API later | separate decision |
| D5 Social | Provider plugins: Meta, GBP, TikTok, YouTube; compose, schedule, stats | ⏸ app reviews (TikTok audit, GBP access) |
| E1 LLM gateway 🔍 | OpenAI-compatible gateway, connections + routing wired, cost caps, usage log | ⏸ keys in `.env` |
| E2 Installer chat | Pre-filter, deterministic chips, quotas, cheapest model | |
| E3 Planner | Monday plan, Friday review, on-demand reports, "Discuss the numbers" chat, drafts only | reads the `v_*` views and `query_metrics` from B-41a/b (BACKEND §11.1); depends on B-41a/b and on the C–E epics that add the remaining views |
| E4 Worker | Hourly watch rules, reminders, anomaly explanations, experiment drafts | |
| E5 WhatsApp Cloud API ⏸ | Official adapter, templates, opt-in, inbound webhook. Owner, 21/12/2026: every WhatsApp Cloud API message and media file, in and out, is stored in the client's timeline from the date the number is connected; LGPD notice to the client, a retention period, role-based access to the timeline | paid per message; never unofficial libraries; retention period to be set by the owner |
| E6 Telegram assistant 🔍 (owner, 21/12/2026) | Owner's assistant in the B-31 bot: reads the database through the B-41a/b views, prepares writes (enter data, run tasks with a report) that happen only after a Confirm button; money changes always need confirmation; answers only Telegram IDs bound by the owner (whitelist, B-31 binding code) | ⏸ LLM API key (paid) via E1; depends on B-31, B-41a/b, E1 |

---

## 7. Critical path and thread plan

```mermaid
flowchart LR
  A01[A-01 Scaffold] --> A02[A-02 Tokens] --> A03[A-03 i18n] --> A04[A-04 Demo seed] --> A05[A-05 Desktop shell] --> A06[A-06 Mobile + roles] --> A07[A-07 Blocks] --> A08[A-08 Chat] --> A09[A-09 Phone test + PWA]
  A09 --> E2[A-10..A-14 Goals, Orders, Quote, installer]
  A09 --> E3[A-15..A-17 Marketing, Metrics]
  E2 --> A18[A-18 Slice A1 check]
  E3 --> A18
  A18 --> E5[A-19..A-22 Orders tabs, Jobs]
  A18 --> E6[A-23..A-35 Remaining sections]
  E5 --> A36[A-36 Phase A acceptance]
  E6 --> A36
  A36 --> B[Phase B, local] --> B38[B-38 VPS in Brazil] --> B40[B-40 Phase B gate]
```

Note: A-02, A-03 and A-04 only depend on A-01 and touch different folders; they could run in parallel (`ASSUMPTION`: kept sequential, as the stage plan says "foundation sequentially").

**Owner review load:** Phase A ≈ 36 PRs. Proposal: one review session per epic (1–13 PRs), each PR ≤ ~400 changed lines excluding generated files and screenshots. Slice A1 is 18 PRs.

---

## 8. Assumptions (reconcile with `00_questions.md`)

| # | Assumption | Impact if wrong |
|---|---|---|
| R1 | Phases A and B are broken into ≤ 1-day tasks; C–E stay at epic level until their phase starts | Re-planning effort before C |
| R2 | Slice A1 = screens with mockups (decided, Q1 A); inside A1, Epic A2 runs before A3 | — |
| R3 | Phone testing over home Wi-Fi (decided, Q10); hosting only with the production VPS (B-38) | — |
| R4 | i18n messages split per namespace to avoid parallel PR conflicts | Merge conflicts in one big JSON |
| R5 | Folder structure in §1 until `05_architecture.md` / `CLAUDE.md` fix it | Paths in "Files" shift |
| R6 | Auth library decided in an ADR at B-08 (Better Auth preferred, smaller setup) | — |
| R7 | Real credentials enter only at B-31 (Telegram, local) and B-25 (Inter, on the VPS) | Mock-only longer |
| R8 | VPS in Brazil and offsite backup provider are owner purchases (⏸) at B-38 (decided: local first, Q11) | Phase B gate waits for the purchase |
| R9 | No staging environment: local dev + one production VPS (cost; owner can add staging later) | Releases are tested locally before install |
