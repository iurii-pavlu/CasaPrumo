# Phase A — phone acceptance checklist

Roadmap task A-36, the gate of Phase A. Phase A is accepted when the owner has walked through this file on his phone (390 px), ticked every line or noted what is wrong in §8, and signed at the end. The slice A1 check (`phase-a1.md`) stays as the record of the first phone test; this file covers all of Phase A again, A1 and A2 together, in roadmap order.

Everything is demo data, invented (LGPD). Nothing is sent to anyone: WhatsApp, Telegram, Pix, e-mail and bank buttons only show what would happen. The demo clock is Monday 07/12/2026 17:42.

## 1. Start the prototype on the PC

1. In `D:\PRUMO`: `git pull`, then `npm ci`.
2. `npm run preview:lan`. It builds the app and prints an address such as `http://192.168.0.12:3000`.
3. If Windows asks, allow Node.js for **private networks** only (`docs/adr/0001-phone-testing.md`).
4. On the phone, on the same Wi-Fi, open the printed address. The phone starts in **Russian**; check Portuguese with the RU/PT switch at the end of each block.
5. To change role: «Ещё» → role switcher at the bottom (on a desktop it is in the footer). In the installer app use Perfil → «В панель владельца (демо)» to come back.

Tip: if something looks wrong, take a screenshot and write the screen and the checklist line in §8.

## 2. Sign-in, offline page, app icon (A-35, A-09)

Sign-in is static in Phase A: any e-mail and password, any 6-digit code. Real accounts and Google Authenticator come in Phase B (B-08, B-09).

- [ ] 2.1 Open `/login`. Title «Вход в панель», a note that this is a demo. «Войти» with empty fields says «Введите e-mail и пароль.»
- [ ] 2.2 Type any e-mail and password, «Войти» → `/login/2fa`: field «Код из 6 цифр» (as in Google Authenticator) and a notice «Новое устройство».
- [ ] 2.3 Letters cannot be typed into the code; «Подтвердить» with fewer than 6 digits says «Нужен код из 6 цифр.» With 6 digits it opens Goals.
- [ ] 2.4 Back on `/login`, pick «Демо: войти как» → Монтажник, sign in, enter a code → the installer app `/m` opens. Then Perfil → «В панель владельца (демо)».
- [ ] 2.5 «Забыли пароль?» → `/reset`: any address gets the same answer «Если этот адрес есть в системе…» (it does not reveal who has an account).
- [ ] 2.6 Open `/offline` directly: «Нет сети», the time of the last connection, no money or client data.
- [ ] 2.7 Add to home screen (Android: Chrome menu; iPhone: Share → «На экран „Домой“»). The Casa Prumo icon appears and opens the app.
- [ ] 2.8 PT: the RU/PT switch on `/login` shows «Entrar no painel».

Over plain `http://` on home Wi-Fi the browser does not run the offline worker or offer the full install dialog (ADR 0003): with Wi-Fi off you see the browser's own error, and Android offers a home-screen shortcut, not «Установить Casa Prumo». Both work on the server with HTTPS (Phase B, B-38). CI checks both with the network switched off (`tests/e2e/auth-offline.spec.ts`).

## 3. Owner (Iurii), screen by screen

Role: Владелец (default). Bottom bar: Цели, Заказы, Монтажи, Финансы, «Ещё».

### 3.1 Цели `/goals` (A-13, A-33)
- [ ] Sprint card: day 12 of 60, launch conditions for Itajaí and Itapema; finance week income R$ 4.870, costs R$ 1.750.
- [ ] Four objectives with key results; record a check-in on a key result.
- [ ] Tasks of the week: tap a task to change its status; «+ задача» adds one.
- [ ] «План от Planner — черновик» (`/goals/plan`): approve one task, reject another; the counter shows what is left. «Открыть задачи в Целях»: the approved task is in the week with the Planner mark, the rejected one is not.
- [ ] «Пятничный обзор» (`/goals/review`): KR changes, three insights, the experiment and the check-in list. Saving check-ins here does **not** move the Goals bars in Phase A (static screen, docs/03_screens.md S-02/S-03); this comes in Phase B.

### 3.2 Заказы `/orders` (A-10, A-19, A-20, A-21)
- [ ] KPI tiles: leads 14, conversion 36% (5 из 14), average ticket R$ 812, paid 7.
- [ ] Воронка: column selector; open a client; «Переместить в…»; «Потерян» asks the reason; «Сдано и оплачено» without Pix asks to confirm.
- [ ] «+ Новая заявка»: paste a wa.me text with a code such as `(IG03)` → the campaign code fills in; a phone that already exists shows «Клиент уже есть: …»; «Сохранить заявку» adds the card.
- [ ] «К дожиму сегодня»: «Открыть WhatsApp» for Carlos marks it sent; «Клиент ответил» clears that order's reminders.
- [ ] «Клиенты»: 17 clients, «без согласия: 6»; the December birthdays segment: 6 clients, 5 can get a mailing. A client opens with «Данные клиента (LGPD)»: export and delete ask to confirm.
- [ ] «Кейсы · 1»: Rafael's complaint is red, overdue since 06/12 18:00; «Написать в WhatsApp» → «В работе»; «Закрыть кейс» needs a решение. Then «Открытых кейсов нет».
- [ ] «Тест цен»: +20% step accepted 4 из 6; small samples are grey.
- [ ] Search by name or phone.

### 3.3 Смета `/orders/quote/0151` (A-11)
- [ ] Patrícia, R$ 530; amber warning below the R$ 750 target with upsells; one tap adds them and recalculates.
- [ ] High ceiling / porcelain / urgent change the total; the margin card is visible to the owner only.
- [ ] «PDF на португальском» opens the preview; «Отправить в WhatsApp» only shows the link.

### 3.4 Монтажи `/jobs` (A-22a, A-22b)
- [ ] Load 72% «13 из 18 слотов», week 07/12–12/12, today's jobs, Pix to receive R$ 840.
- [ ] On the phone a day list (on the desktop a week grid). Open a job: times, checklist, photos, Pix, review.
- [ ] «Перенести» moves a planned job to a free slot; «Сменить мастера» says there is one installer.
- [ ] Open Juliana's job (Fri 11/12, #0145) → «Открыть заказ» opens order #0145 on Orders with Juliana's card (fixed in A-36). Jobs of older paid orders have no such button: those orders are not in the demo pipeline.
- [ ] «Склад и инструменты»: «Ниже минимума: 2», low rows amber; «Выдать» / «Вернуть» a tool.

### 3.5 Финансы `/finance` (A-23, A-24a, A-24b)
- [ ] Сводка: cash R$ 8.430 (+R$ 980 today, as in the top bar), week income R$ 4.870, costs R$ 1.750, profit R$ 3.120, sprint profit R$ 5.640.
- [ ] Операции: filters; an order link opens the order; «+ Операция» adds an entry with a receipt stub.
- [ ] P&L: period selector and breakdown by city / channel / person / service.
- [ ] Выплаты: the installer's December, 11 работ, R$ 2.420, due 05/01/2027. The owner marks it paid (proof) → an expense appears in Операции.
- [ ] Налоги: MEI, DAS for November due 21/12; every figure is labelled as an estimate to check with the accountant.
- [ ] «Pix без заказа»: 2 payments; matching J. S. to #0145 updates the same income, the totals stay the same.
- [ ] «Пакет бухгалтеру»: package for 11/2026, CSV preview, «Отправить после проверки» needs the owner's approval.

### 3.6 Команда `/team` (A-29)
- [ ] 5 people, «рейтинг между людьми выключен».
- [ ] Мастер 1: Pleno, 11 / 30 заказов, R$ 6.050, 4,8 from 5 reviews, skills matrix, pay model «MEI-субподряд · % от каждой работы», tools on hand.
- [ ] External people (contractors, accountant) have no grade and no stats.

### 3.7 Маркетинг `/marketing` (A-15) and Метрики `/metrics` (A-16, A-17)
- [ ] Marketing, city Блуменау: leads 9, CAC R$ 100, revenue R$ 2.535, ROAS 8,5; the city stays selected across sections.
- [ ] «Открыть заявку» opens the record; Meta Ads row → its campaigns; «Панель подрядчика» opens the contractor preview.
- [ ] Metrics: main metric 36%, +7 p.p., three alerts, funnel 31 → 14 → 11 → 5 → 4 → 3.
- [ ] Tabs Каналы, Юнит-экономика, Тревоги и пороги (change a limit), Эксперименты (launch one).

### 3.8 Соцсети `/social` (A-32)
- [ ] Календарь: December 2026, drafts dashed, today marked; a post opens with text and stats; months move back and forth.
- [ ] Новый пост: no network → «Выберите хотя бы одну соцсеть.»; TikTok without video, Google Business «ждём доступ к API», YouTube quota warnings; a valid post appears in the calendar.
- [ ] Статистика: last week per network, agrees with Marketing → Соцсети.
- [ ] Connected accounts show followers and status from Settings → Интеграции.

### 3.9 Партнёры `/partners` (A-30)
- [ ] KR «2 / 5», as on Goals; the city tab filters the list, the KR stays company-wide.
- [ ] Studio Linha: terms, orders (#0152), revenue, the B2B price list. «+ Партнёр» adds one with a commission.

### 3.10 Рассылки `/mailing` (A-31)
- [ ] Шаблоны: wa.me-only banner, PT-BR preview with «{nome} — имя клиента».
- [ ] Очередь from the Clients segment «День рождения: декабрь»: 6 in the segment, 5 queued, «без согласия: 1 — не попадут в очередь»; one-by-one mode opens each chat and marks it sent.
- [ ] Журнал отправок: the earlier campaign of 04/12/2026 10:11, newest first.

### 3.11 Отчёты `/reports` (A-25a, A-25b)
- [ ] Журнал и копии: backup cards (last copy today 03:00, 142 MB, check OK), the journal for 07/12 with 13 records; filters combine; a record opens read-only with masked data; «Скачать журнал за день (.csv)».
- [ ] Отчёты: P&L for 30/11–06/12 matches Goals and Finance (R$ 4.870 / R$ 1.750 / R$ 3.120); type, period and city change the preview; CSV and PDF.
- [ ] Расход ИИ: December spend against the daily cap; «Мастер 1 сегодня: 8 из 20 вопросов».

### 3.12 Настройки (gear in the top bar) (A-26, A-27, A-28a, A-28b)
- [ ] Компания: change the target average ticket R$ 750 → R$ 900, save; the quote for Patrícia now says «ниже цели R$ 900 на R$ 370». Set it back to R$ 750.
- [ ] Пользователи и права: 5 users, the permission matrix, devices; invite a user; deactivate asks first and can be undone.
- [ ] ИИ и уведомления: a saved key shows only as ••••last4; Telegram token write-only; notification rules and quiet hours.
- [ ] Интеграции: each adapter shows its env variable names and «Мок · ждёт ключи»; no secret field anywhere.
- [ ] Сервер и обновления: «Доступна v0.4.0»; «Установить» asks first, then plays 5 steps; a reboot «сейчас» asks first.
- [ ] Резервные копии: cards, schedule, restore test and the list of runs.

### 3.13 Everywhere (owner)
- [ ] The round chat button answers for each screen; Esc or the cross closes it and stays on the same screen.
- [ ] RU/PT switch: every screen above reads correctly in Portuguese; switch back.
- [ ] Nothing is cut off, overlaps or needs zooming; wide tables scroll sideways; buttons are easy to tap.

## 4. Other roles (switch in «Ещё»)

### 4.1 Менеджер
- [ ] Sees Цели, Заказы, Монтажи, Маркетинг, Метрики, Соцсети, Партнёры, Рассылки. No cash in the top bar.
- [ ] Финансы, Команда, Отчёты and Настройки say «Раздел недоступен».
- [ ] Quote without the margin card; Clients without LGPD export/delete; no Planner buttons on Goals.
- [ ] Social read-only (cannot schedule); Partners: adds a partner but not the commission terms.

### 4.2 Бухгалтер
- [ ] Sees only Финансы and Отчёты (plus cash in the top bar); no AI chat button.
- [ ] Finance read-only: no «+ Операция», cannot mark the payout paid or match Pix; exports and the accountant package preview work.
- [ ] Reports: report exports only, no journal and no backups.

### 4.3 Подрядчик · реклама
- [ ] Lands on «Моя панель»: own campaigns (IG03, IG04), KPIs, own tasks, «Скачать отчёт»; the panel follows the city tabs.
- [ ] No client names or phones, no company money; Маркетинг, Метрики, Заказы, Финансы and Соцсети are closed.

### 4.4 Подрядчик · контент
- [ ] «Моя панель» shows own published posts and what comes next, no campaigns.
- [ ] Соцсети shows only own posts, read-only; no company accounts or follower totals.

### 4.5 Монтажник (installer phone) `/m` (A-12, A-14)
- [ ] Hoje: 3 jobs in BC; Beatriz first. «Начать работу» → photos → checklist → «Завершить работу» → Pix → «Симулировать оплату» → paid → next job Cláudia.
- [ ] Agenda (next 7 days), Склад («Использовал 1» lowers the count, the same number shows in Jobs → Склад), Perfil: R$ 2.420 on 05/01/2027, 11 of 30.
- [ ] Assistant: three chips answer, an off-topic question is refused, counter 8 → 9 → 10 of 20.
- [ ] No company cash, revenue or other people's figures anywhere.
- [ ] Text is readable without glasses; every button is clear without explanation.

## 5. Automated checks (CI)

- `tests/e2e/phase-a-check.spec.ts`: every Phase A screen and tab opens in RU and PT-BR at 390 and 1440 px without console errors, missing messages or raw message keys; each role (manager, accountant, ads contractor, content contractor) opens exactly the pages of `src/lib/permissions.ts`; the installer app shows no company figures.
- `npm run i18n:check`: RU and PT-BR have the same keys (2 231 at A-36).
- One spec per screen (`tests/e2e/*.spec.ts`) with the flows above; screenshots at 390 and 1440 px in the CI artifact `screenshots`.
- `tests/e2e/lcp.spec.ts` (A-37): load speed of Hoje (`/m`) and Orders (`/orders`) on a throttled phone, in place of Lighthouse mobile (§7). Each screen is loaded cold three times at 390 px with Slow 4G (562,5 ms latency, 1,47 Mbps down) and the CPU 4× slower; the median Largest Contentful Paint must stay under 2,5 s. The measured values are printed in the CI log and attached to the Playwright report.

## 6. Known limits of Phase A, moved to Phase B or later

- No real accounts: sign-in and the 2FA code accept anything; the role switcher replaces permissions. Real login, Google Authenticator TOTP for every role (owner's decision of 13/12; the roadmap says owner and manager, B-09 is updated then), devices and sessions: B-08…B-12.
- No database: changes live in the browser (localStorage) and reset on another phone. Phase B moves the same screens to PostgreSQL (B-01…B-06).
- Nothing is sent: WhatsApp, Telegram, e-mail invites, Pix charges and bank webhooks are simulated (B-17, B-18, B-22…B-25, B-30…B-32, B-35).
- Check-ins (Goals and the Friday review) are not saved and do not recompute progress; Planner drafts are canned (Phase B / E).
- Payouts are not computed from paid jobs; commissions for partners are shown, not accrued (Phase B, payroll in Phase D).
- Server updates and backups are a step-by-step simulation; no real backup runs (backups B-36, B-37, B-39; updates later in Phase B).
- Offline page and full app install need HTTPS: on home Wi-Fi only the home-screen shortcut works (B-38 server).
- Ads, GA4, social networks and AI visibility are demo figures (Phase C, D).

### Demo data that differs between screens on purpose

`docs/03_screens.md` §9 (A12) keeps the mockup numbers even where two screens count different things. Phase B removes these, because every screen then reads one database.

| What you may notice | Why | Phase B |
|---|---|---|
| Marketing revenue by channel (Blumenau R$ 2.535) ≠ Finance → P&L by channel; both total R$ 4.870 | Marketing counts orders closed by the lead's channel (Billboard mockup); P&L counts cash received, including measurement visits and two Pix not yet matched to an order | Both read `ledger_entries` joined to the lead's channel |
| Installer: 11 jobs and R$ 6.050 in December (Workshop mockup, Team, payout R$ 2.420) vs 5 paid installer jobs in the December ledger | The installer figures come from the mockup; the ledger holds only the week used by Goals and Finance | Payout and Team stats are computed from paid jobs |
| Payout R$ 2.420 is not in Операции | Cash basis: the expense enters on the payout day (05/01) or when the owner marks it paid | Same rule, real data |
| Conversion 36% on Orders and Metrics vs 31% on Goals | Week KPI vs since sprint start (§9) | Kept: different periods |

### Open questions for the owner

1. ~~Lighthouse (§7)~~: decided 15/12, the lighter Playwright check (A-37).
2. Team is not split by the city tabs (one installer works both cities). Keep it that way?
3. Should the demo data be aligned now (one ledger behind Marketing, Team and payouts), or is it fine to leave it to Phase B as in the table above?

## 7. Load speed (decided 15/12: Playwright check)

Roadmap A-36 asks for Lighthouse mobile on Hoje and Orders, LCP < 2,5 s on throttled 4G. The owner chose the lighter option on 15/12: a Playwright test instead of `lighthouse` as a dev dependency (about 19,5 MB unpacked plus ~20 packages and minutes of CI per run).

`tests/e2e/lcp.spec.ts` (A-37), in the `mobile-390` project only:
- Throttling as Lighthouse mobile with DevTools throttling: latency 150 ms × 3,75 = 562,5 ms, download 1,6 Mbps × 0,9, upload 750 kbps × 0,9, CPU 4× slower (Chrome DevTools Protocol, no new package).
- Each run opens a new browser context with the cache off, so it is a first visit; the server is warmed once before.
- LCP is read in the page with `PerformanceObserver` (`largest-contentful-paint`) after the screen is shown, the network is idle and one more second.
- Chrome's emulation slows downloads but in CI did not delay the page's own HTML request, so the test holds the HTML back for one round trip (562,5 ms) itself.
- Three runs per screen; the median must be under 2 500 ms. Guards fail the test if the HTML came back faster than one round trip or the JS downloaded faster than the 4G rate allows, i.e. throttling did not apply.
- It checks LCP only, not the rest of a Lighthouse report (CLS, TBT, accessibility, SEO).
- The CI runner is not a real phone, and a run on a busy runner can be slower; a red result shows the numbers per run, the time to first byte and the LCP element.

## 8. Fixes found (owner fills in)

| # | Role / phone | Screen | Checklist line | What is wrong or confusing | Priority (now / Phase B / later) |
|---|---|---|---|---|---|
| 1 | | | | | |
| 2 | | | | | |
| 3 | | | | | |

Fixes marked "now" become small PRs before Phase B starts; the rest go to the roadmap backlog.

**Sign-off.** Phase A accepted: ☐ yes ☐ with the fixes above. Date: ____ Owner: ____
