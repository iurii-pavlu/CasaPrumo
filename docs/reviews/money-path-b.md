# Money-path review, Phase B (B-47)

> **Кратко (RU).** Проверен весь путь денег: смета → заказ → монтаж → Pix → оплата → книга операций → начисления мастерам → комиссия партнёра → P&L и выгрузки. **Счёт верный:** сквозной тест прогоняет пять заказов и сверяет все итоги с суммами, посчитанными вручную, до сентаво; повторные уведомления банка деньги не удваивают. **Но запускать с реальными деньгами пока нельзя: три блокера, и все про недостающие шаги, а не про ошибки в счёте.** B1: в панели нельзя закрепить за заказом сумму, мастера и выезд, поэтому реальный заказ не дойдёт до оплаты. B2: нельзя задать модель оплаты мастера и сохранить выплату ему, поэтому прибыль и касса завышены. B3: на чистом сервере нет ни городов, ни услуг, ни цен, и внести их негде. Ещё пять пунктов стоит исправить до первого реального Pix.

| | |
|---|---|
| Date | 22/12/2026 |
| Reviewed code | `5009873` (#161, on top of #160 and #159, which are not in `main` yet); #167 (`7c5ae6a`) read for its view only |
| Against | `docs/BACKEND.md` §2–§4, §6–§8; `docs/06_roadmap.md` row B-47 |
| Reviewer | A separate session that wrote none of this code |
| Verdict | **Not ready for real money: 3 blockers open.** The arithmetic, idempotency, journal and row limits of what is built hold |
| Repeat | With payroll and taxes, before the Phase D gate (D1) |

Severity:

- **Blocker**: with real money the path cannot be finished in the panel, or the books are wrong, and the owner has no way to put it right there. Fixed before B-38b.
- **Should fix**: wrong or silent in a case that will happen sooner or later; there is a workaround by hand. Before B-25b (the first real Pix) unless said otherwise.
- **Minor**: no wrong money today.

---

## 1. Full-path test

`tests/integration/payments/money-path.test.ts`, with the figures and how each was worked out in `money-path.fixture.ts`. It runs on a real PostgreSQL as the app role with row-level security, on emptied tables (so totals are absolute), with the Banco Inter mock. All through the app's own services, except the step that has none (B1).

| Order | What happens | Total | Received | Installers | Commission | Margin |
|---|---|---|---|---|---|---|
| A | Two services at +20 %, high ceiling, porcelain, travel; cash advance, the rest by Pix; the webhook delivered three times; two installers | R$ 1.505,28 | 300,00 + 1.205,28 | 361,27 + 200,68 | 112,90 | 863,25 |
| B | A partial Pix whose webhook is lost (found by the reconcile, then the webhook arrives late), the rest by a Pix with no charge, matched by the owner | R$ 200,06 | 120,00 + 80,06 | 80,02 | none | 78,54 |
| C | A transfer, marked paid by hand, then cash and a matched Pix; two commission top-ups and a correction | R$ 506,16 | 200,01 + 100,07 + 206,08 | 202,46 | 15,00 + 7,51 + 15,45 − 2,96 = 35,00 | 249,11 |
| D | A card advance, then the client cancels: refused (`HAS_PAYMENTS`) | R$ 200,06 | 50,00 | | | |
| E | The client refuses the quote | R$ 200,06 | 0 | | | |
| (none) | A Pix for a charge the panel never made: stays in the inbox | | 7,77 | | | |

Also: the partner's payout, a second tap, its undo and the payout again; an expense and an investment typed by hand; a refund reported by the bank.

What must agree at the end, and does:

| Figure | By hand | Compared in |
|---|---|---|
| Income | R$ 2.269,27 | confirmed payments, ledger, Finance, `v_pnl`, accountant package |
| Pix part of it | R$ 1.619,19 | ledger and the bank's own list; a last reconcile books nothing |
| Expenses | R$ 181,23 (partner 147,90 + typed 33,33) | Finance, `v_pnl`, accountant package |
| Profit | R$ 2.088,04 | Finance, `v_pnl`, metric `net_profit` |
| Cash | R$ 2.988,04 (opening 1.000,00) | Finance; the ledger CSV adds up to the change, R$ 1.988,04 |
| Installer pay due | R$ 643,75 and R$ 200,68 | accruals, payouts, and the installer part of the margins |
| Gross margin | R$ 1.190,90 | snapshots, `v_pnl`, metric `gross_margin` |

The test also checks that every payment is income exactly once (amount, order, method, São Paulo day), that every money row has its journal entry, the deferred database checks of migrations 0004 and 0006, and what a manager and each installer can see.

**The profit above does not contain the R$ 844,43 owed to the installers.** That is right until they are paid (cash basis), but today paying them cannot be recorded: finding B2.

---

## 2. Blockers

### B1. An order cannot get its amount, its installers or its visit

**What:** nothing in the app writes `orders.final_amount_cents`, `jobs` or `order_installers`. The only code that does is the demo seed. So a real order stops right after the client agrees:

- the board moves it to «Монтаж в графике», but no visit appears in Jobs or on the installer's phone, so there is no Start, no Finish and no Pix QR;
- without an amount, «Оплата получена» is refused (`NOT_PAYABLE`), the paid mark is refused (`NO_AMOUNT`), and Finish would be refused (`AMOUNT_MISSING`);
- the board hides the gap: it shows the sent quote's total where the agreed amount is empty (`src/server/repositories/db/orders.ts:138`).

In Jobs, «Перенести» and «Сменить мастера» are kept in the browser only (`localStorage`, `src/features/jobs/use-jobs.ts`), also with the database. The installer's phone never learns of them, and pay would go to the person on `order_installers`, not to the one the owner sees.

**Against:** BACKEND §2 (Orders & jobs), §4.4; phase-b §3 gate item 1 (lead → quote → … → order → job → Pix).

**Reproduce:** `git grep -nE "insert\((schema\.)?(jobs|orderInstallers)\)|finalAmountCents:" -- src` finds writers in `src/db/seed/demo.ts` only. With the database: a new lead, send its quote, move it to «Монтаж в графике», open Jobs: nothing there; the order's card has no «Оплата получена».

**Why it was not seen:** every test and e2e run starts from seeded orders. The full-path test has to fill this step with SQL (`agree`).

**Fix (own PRs):** a service «Клиент согласился» for the owner or a manager, journalled, under the order's lock: the agreed amount (the sent quote's total by default; another amount needs a reason), the installers with shares adding up to 100 %, the day and time of the visit. Then reschedule and reassign on the server while the job has not started, and a change of the amount until Finish. More than a day: split the server and the screens. Then replace `agree` in the test with it.

### B2. Installer pay cannot be set up or paid out

**What:** two halves of the same path are missing.

1. **Pay models** (`pay_models`) have no writer outside the seed; Settings and Team only show them. For a real installer the accrual finds none and accrues nothing (`no_pay_model`, `src/server/payouts/accrual.ts:247`). The order's journal says so, but a paid order is never accrued again, so entering the model later does not repair it.
2. **«Отметить выплату»** in Finance → Выплаты changes the open page only (`finance-screen.tsx`, `MarkPaidDrawer`; the window itself says «не сохраняется»), also with the database. After a reload the payout is due again and the expense is gone. The ledger refuses a hand-typed `payouts` row on purpose (BACKEND §4.10), so there is no second way to book it correctly.

**Effect:** profit and cash never lose the installers' pay. In the test that is R$ 844,43 of R$ 2.211,50 of paid orders, 38 % of revenue.

**Against:** BACKEND §4.4 (payout accrual), §4.10 («booked from Выплаты only»), §2 (`payouts` due/paid with proof). The roadmap has «payouts due/paid with proof» in Phase D (D1), after go-live, but the panel takes real money from B-38b on.

**Reproduce:** with the database, Finance → Выплаты → «Отметить выплату» → «Выплачено», then reload. `git grep -nE "(insert|update)\((schema\.)?(payModels|payouts)\)" -- src` finds the seed, and the accrual that opens payouts and adds to them; nothing marks one paid.

**Fix (own PR, brought forward from D1):** the owner sets a person's pay model from a date (a percentage of the job is enough now); `payOutInstaller`, like the partner payout: the total the screen showed or `STALE`, one ledger expense linked by `payout_id`, method and day, an undo with a reason, a journal entry each. Decide there what happens to orders paid before the model existed. Until then, hide the button when the database is used.

### B3. A clean server has no cities, services or prices, and no screen to enter them

**What:** the migrations fill only `role_permissions`. Cities, the price list, price steps, stages, message templates and the company's legal data come from the demo seed, which must not run on the real server. No screen adds them: Settings → Компания edits the quote rules and travel fees, the rest is shown read-only from `src/demo/`. On a fresh install «+ Новая заявка» is refused for every city (`src/server/leads/intake.ts:96`), and the quote has nothing to sell.

**Against:** BACKEND §1 (configuration lives in config tables), §4.1, §4.2; phase-b §3 items 1 and 3. `docs/RUNBOOK_INSTALL.md` does not mention the step.

**Reproduce:** apply `drizzle/*.sql` to an empty PostgreSQL 16, then count rows: `role_permissions` 65, every other table 0 (checked for this review).

**Fix (own PR):** one command run once at install, like `owner:create`, that loads the real starting data (cities, services with prices, steps, PT-BR templates) from a file the owner approves, journalled, refusing a database that already has them; a step in the install runbook and in its rehearsal. Editing the price list and the legal data (`company.legal`, so also the CNPJ on the PDF, has no screen either) can follow as a separate small task.

---

## 3. Should fix

### S1. Money given back, or recorded by mistake, cannot be booked

Known in part («Pix refunds are only logged»); the review shows how far it reaches:

- a refunded Pix stays full income; the order stays paid, with the installers' pay, the commission and the margin on the full amount;
- a payment typed by hand on the wrong order, or with the wrong amount, method or day, cannot be undone: its ledger row is locked and `payments` has no reversal service. The order may already be paid, with pay accrued;
- an order with an advance can never be closed as lost: «сначала верните аванс» (`HAS_PAYMENTS`), but nothing records the return;
- the schema plans a refund as a `reversed` payment, yet migration 0006 refuses it on a paid order at COMMIT (checked on PostgreSQL: «is paid but confirmed payments are 0 of 45000»), so the service must also decide the order's new state;
- a Pix already refunded in full when the panel first sees it is booked as a normal payment and can turn the order paid.

**Workaround:** an expense typed by hand with the order named (category «прочее»). Profit and cash are then right, but revenue is too high, which matters for the MEI ceiling.

**Fix:** one service «Возврат / ошибка в оплате» (owner, reason, all or part, by the original payment), the order's state after it, what happens to pay and commission not yet paid out, and a negative line or a reversal in the ledger agreed with the accountant. Before B-25b.

### S2. The owner is not told about a refund or a Pix that could not be booked

A refund arrives as a repeat of a known Pix, and repeats are silent (`src/server/payments/pix-alert.ts:72`). A bank-made refund (MED, a fraud claim) would only show in the journal. The same holds for a Pix the reconcile leaves out (`NOT_BOOKABLE`, `RETRY`) or a window cut at 7 days: a journal entry and a server log line. **Fix:** queue an urgent notification for the three cases. Small; before B-25b.

### S3. One unexpected Pix record stops the reconcile for all of them

`parseReceivedPixList` returns nothing when any entry does not parse (`src/server/payments/webhook.ts:198`), the adapter then throws (`inter-adapter.ts:178`) and the run books nothing. The record stays in the window, so every run fails the same way, for up to 7 days, and lost webhooks are not recovered meanwhile. A webhook with one such entry is refused whole too (400). The parser is strict on fields the panel does not need: `chave` is required although nothing uses it, the payer's text and name have length limits. Whether Banco Inter always sends `chave` was not verified. **Fix:** require only EndToEndId, amount and time; in a list, leave the bad entry out, count and journal it, book the rest. Before B-25b.

### S4. Nothing checks every day that the books agree

The database makes sure a payment is income at most once, but not that it is income at all: a `payments` row without a ledger row commits (checked). Today the services always write both, and the full-path test proves it. For real money a nightly job should run the same comparisons (payments = ledger income; payouts = their accruals; paid commissions = their expense; paid orders = their payments or an override), write one journal line and alert on a difference. The queries are in the test. Before go-live if time allows; at the latest with D1.

### S5. Row-level security on `users`, and who may write roles and settings

The question left open by B-12a. **Recommendation: keep `users` without a read policy, and add a write guard.**

- **Reading:** the sign-in must find a person before anyone is known, and every role's screens name people. A policy would need an exception for exactly the path it should protect. The table holds no password, code or token, and the agents' roles cannot read it (#162). What is left is that a query added by mistake could show staff e-mails and phones to a role that should not have them; a view with names only, for everyone but the owner, would close that later.
- **Writing:** the whole money path trusts `users.role` and `users.status` («the active owner»), and `settings` decides opening cash, tax share, pay day and prices. Both can be changed by the app's login in any person's scope; only the services stand in between. `partners.commission_bp` is already guarded by a trigger (0026, 0027). The same kind of trigger should refuse a change of `users.role` or an insert with role `owner`, and any write to `settings`, in a session scoped as someone other than the owner or the server.

One small migration plus the scope set in `src/server/users/` and `src/server/settings/`. Not a go-live blocker; before D1, when pay moves in.

---

## 4. Minor

| # | Finding | Where |
|---|---|---|
| M1 | A refund the bank refused (`NAO_REALIZADO`) is journalled as «Банк сообщил о возврате», and one refund seen first in progress, then done, reads as two | `src/server/payments/booking.ts:120` |
| M2 | §6 asks for an `Idempotency-Key` header on payment POSTs and for webhooks processed in a job. The code uses the figure the screen showed (`STALE`) and unique bank ids instead, and books inside the webhook request. Both hold up here, but a deviation needs a short ADR (BACKEND, top) | `payment-actions.ts`, `webhook-intake.ts` |
| M3 | The metric `revenue` and the partner's revenue are the agreed amounts of paid orders, not money received; for an order marked paid by hand they run ahead of the P&L. The metric's description says so, the partner view does not | `src/server/reporting/metrics.ts`, `v_partners` |
| M4 | Months are never closed: a payment, an expense or a payout dated in an old month changes a P&L already sent to the accountant (a payment's day may go back to 01/01/2020, which also picks the pay model and partner terms of that day). Period closing is Phase D; until then a warning for a day before the current month would catch typing mistakes | `manual-payment.ts`, `ledger-entry.ts` |
| M5 | Each installer's share is rounded on its own, so three equal shares can add up to one centavo more or less than the whole. The margin counts the same figures, so nothing disagrees | `src/server/payouts/accrual.ts` |
| M6 | An order finished and never paid can leave «ждёт оплату» only by being marked paid. There is no «долг списан» | `src/server/orders/moves.ts` (`MONEY_OWED`) |

---

## 5. What was checked

| BACKEND | Checked | Result |
|---|---|---|
| §1 principles, §3.1 centavos and rounding | Quote engine, `percentOf`, `shareOfShare`, commissions, margin, CSV; no float arithmetic on amounts outside display text; upper limits keep products inside safe integers | Holds. One rounding per component, half away from zero |
| §2 model | Money tables, their checks and unique keys, migrations 0005, 0006, 0020, 0026–0029 | Holds; writers missing: B1, B2, B3 |
| §3.2 paid only with the money, or an audited override | Every writer of `orders.status`; the deferred trigger; the test runs it after each step | Holds |
| §3.3 one active charge, txid | `charges.ts`, unique indexes; a QR is withdrawn at the bank before other money is taken | Holds |
| §3.4 idempotent by EndToEndId | Booking, webhook, reconcile and match take one lock per Pix; three deliveries in the test, parallel ones in the existing concurrency tests | Holds |
| §3.6 rows by role | Policies of 0013 and 0020 on the money tables; a manager sees no ledger, payouts, commissions or margins; an installer only their own pay | Holds; `users`, `settings`: S5 |
| §3.7 a journal entry for every write | Read in every service; the test looks for an entry for every money row | Holds |
| §4.2 quote | Engine, save, today's prices at sending, totals re-checked in the PDF | Holds |
| §4.4 Pix, partial, unmatched, lost webhook, by hand | Services read line by line; lock order Pix → order → charge → commission | Holds; S1, S2, S3 |
| §4.4 installer accrual | Amount equals the margin's figure; month and closed payouts | Accrual holds; before and after it: B2 |
| §4.4 partner commission, B-42a to B-42e | Base on money received, top-ups, corrections, payout, undo, one lock order | Holds; two decisions with the owner (section 6) |
| §4.5 margin | Snapshot at payment; three orders worked out by hand | Holds; does not count the commission (known) |
| §4.8–§4.10 accountant package, opening cash, ledger | Package and CSV against the ledger; locked rows | Holds |
| §4.12 board moves | Paid mark, lost with money, refused states | Holds; B1, S1, M6 |
| §6 conventions | Webhook secret and certificate check, Caddy drops an outside `X-Client-Verify`, size limits, error answers without details | Holds; M2 |
| §7 rights | `authorize` on every money action and export, then the active owner checked again in the service | Holds |
| §8 journal | Actor, section and amounts of money entries; no payer name or QR text | Holds |
| §11.1 agents' money views | `v_pnl`, metrics against the same books; #167 `commission_due_cents` = accrued rows, corrections included | Holds; M3 |

## 6. Open, not findings of this review

- The commission on an order marked paid by hand before any money came: the owner's decision (B-42e, branch not built).
- Whether an order's margin should subtract the partner commission: the owner's decision.
- Payroll and taxes: Phase D, with a repeat of this review.

## 7. What could not be checked

- **Real Banco Inter:** the answers come from fixtures written from the BCB specification, not recorded at the bank. Field names, scopes, the base URL, refund notices, retries and mTLS are open until B-25b (one real R$ 1 Pix, then a refund of it).
- **A real server:** Caddy with the bank's certificate, clock and time zone of the host, the worker over days, restore with real data (B-38b).
- **Screens by hand:** the money screens were read in code and are covered by the Playwright runs in CI; nobody clicked through them for this review.
- **Load:** one owner and a few installers were assumed. Parallel payments are covered by the existing concurrency tests, not measured here.
- The other open PRs (#127, #130, #157, #158, #162–#166) are outside this review.

## 8. Before go-live

1. B1, B2 and B3, each in its own PR with its own review. Replace the SQL step of the full-path test with the new service and add the installer payout to it.
2. S1, S2 and S3 before the first real Pix (B-25b).
3. Run this list again on the merged code and close the review here.
