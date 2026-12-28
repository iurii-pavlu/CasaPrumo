# 03 — Screens: sitemap, navigation and per-screen spec

> **Кратко (RU).** Это спецификация прототипа фазы A: какие экраны есть у каждой роли, как между ними ходить и что на каждом экране лежит, какие действия доступны и как выглядят пустое, загрузочное и ошибочное состояния.
> Десять экранов с макетами (`docs/mockups/`) описаны по макетам, их цифры и тексты — эталон демо-данных.
> Экраны без макетов (Финансы, Команда, Соцсети, Партнёры, Рассылки, расписание монтажей, кабинеты подрядчика и бухгалтера) описаны короче и помечены `GUESS`: это моё предложение, его надо подтвердить.
> Решения, которые я принял без ответа владельца, помечены `ASSUMPTION` и сведены в раздел 10; ответы из `00_questions.md` (07/12) уже учтены: язык запоминается у пользователя, игровых терминов нет, ClickUp не нужен.
> Порядок сборки экранов и задачи — в `06_roadmap.md`.

Markers used in this file:

| Marker | Meaning |
|---|---|
| `MOCKUP: X` | Layout, copy and demo numbers come from `docs/mockups/X.dc.html`. Match it. A rendered PDF of all mockups from the owner is in the project files (`planning/mockups.pdf`), not in the repo. |
| `GUESS` | No mockup exists. Proposed content; confirm with the owner before or during the screen's task. |
| `ASSUMPTION` | A product decision taken without the owner's answer. Listed in section 10. |
| `PHASE A` / `LATER` | What the clickable prototype must show vs. what only the real build needs. |

---

## 1. Global rules for every screen

- **Prototype only (Phase A):** no backend, no auth, no integrations. Data comes from a typed seed module (`src/demo/`) consistent with section 9. Every mutating action updates local state and shows a toast; nothing leaves the browser. A **"ДЕМО-ДАННЫЕ / DADOS DE DEMONSTRAÇÃO"** badge sits in the footer (it is in every mockup).
- **i18n:** every string through a key, RU and PT-BR. Client-facing texts (quote message, PDF, review request, mailing templates) are always PT-BR regardless of UI language. Formats: `R$ 1.180`, `07/12/2026`, 24-hour time, `America/Sao_Paulo`.
- **Plain view [V]:** every screen has a plain variant: no background map, no window chrome, cards become a single column, charts become tables with the same numbers. The plain view must render without waiting for the background image. The toggle persists per user (localStorage in Phase A).
- **Small-n rule:** any percentage is shown with its counts (`5 из 14`) and greyed when n is below the metric's `min_n` (BACKEND §20).
- **"Discuss with AI":** every KPI number and table row has this action (context menu / long-press). In Phase A it opens the chat panel with a prefilled question and a canned answer.
- **States.** Each screen defines three states. Defaults unless the screen says otherwise:
  - *Loading:* skeleton cards in the final layout (no spinners over the whole window). A `?state=loading` query param shows it for review and tests; the screens themselves render their content at once (A-37b: the first paint must be the real screen for LCP < 2,5 s on a slow phone).
  - *Empty:* one sentence saying why it is empty + one primary action (e.g. "Пока нет заявок · + Новая заявка"). `?state=empty` forces it.
  - *Error:* inline card "Не удалось загрузить · Повторить" scoped to the failed block; the rest of the screen stays usable. `?state=error` forces it. `ASSUMPTION`: the `?state=` switch exists so the owner and Playwright can review states without code.
- **Permissions:** blocks a role cannot see are not rendered (not blurred). Section 8 is the matrix.
- **Tap targets:** ≥ 44 px everywhere, ≥ 48 px in the installer app.

---

## 2. Roles and entry points

| Role | Default language | Lands on | Layout |
|---|---|---|---|
| Owner (Iurii) | RU (seed) | Home (`/home`, S-00; Goals until H-01) | Desktop shell; mobile shell with bottom bar |
| Manager / attendant (future) | RU (seed) | Home (`/home`, S-00) | Same shell, fewer sections |
| Installer | RU for the current installer (seed); PT-BR for future installers | Hoje (`/m/hoje`) | Installer app, phone-only layout, no map shell |
| Contractor (ads, content) | PT-BR (seed) | My results (`/partner-panel`) | Same shell, only Marketing-own, Social (content contractor), Reports-own |
| Accountant | PT-BR (seed) | Finance (`/finance`) | Same shell, Finance read-only + exports |

**Language (decided, `00_questions.md` Q4):** one permanent RU/PT switch in every layout; the choice is remembered per user (`users.locale`; localStorage + cookie in Phase A) and wins over any default. The "Default language" column is only the seeded value. Client-facing texts stay PT-BR whatever the UI language.

**Phase A role switcher** `ASSUMPTION`: a small "Роль: Владелец ▾" select in the top bar next to the language switch (only when `NEXT_PUBLIC_DEMO=1`). Switching role reloads the landing route for that role and filters navigation exactly as section 8. There is no login screen in Phase A; the login, 2FA and password-reset screens are specified in 6.12 for Phase B and shown in the prototype as static pages.

---

## 3. Sitemap

```mermaid
flowchart LR
  subgraph Shell[Desktop / mobile shell]
    G[Goals /goals] --> G2[Weekly review /goals/review]
    G --> G3[Plan draft /goals/plan]
    G --> G4[First steps /goals/first-steps]
    O[Orders /orders] --> O1[Pipeline]
    O --> O2[Clients]
    O --> O3[Cases]
    O --> O4[Price test]
    O --> O5[To follow up today]
    O1 --> OD[Client drawer]
    OD --> Q[Quote /orders/quote/:id]
    J[Jobs /jobs] --> J1[Schedule]
    J --> J2[Job detail /jobs/:id]
    J --> J3[Stock & tools]
    F[Finance /finance] --> F1[Ledger]
    F --> F2[P&L]
    F --> F3[Payouts]
    F --> F4[Taxes]
    F --> F5[Pix inbox]
    F --> F6[Accountant package]
    T[Team /team] --> T1[Person card /team/:id]
    M[Marketing /marketing] --> M1[Channels / Campaigns / Social]
    MX[Metrics /metrics] --> MX1[Funnel & OMTM]
    MX --> MX2[Channels]
    MX --> MX3[Unit economics]
    MX --> MX4[Alerts & thresholds]
    MX --> MX5[Experiments]
    MX --> MX6[AI visibility]
    S[Social /social] --> S1[Calendar]
    S --> S2[Composer]
    S --> S3[Stats]
    P[Partners /partners] --> P1[Partner card /partners/:id]
    ML[Mailing /mailing] --> ML1[Templates]
    ML --> ML2[Campaign queue]
    ML --> ML3[Send log]
    R[Reports /reports] --> R1[Journal & backups]
    R --> R2[Report builder]
    R --> R3[AI usage]
    ST[Settings /settings] --> ST1[Company]
    ST --> ST2[Users & permissions]
    ST --> ST3[AI & notifications]
    ST --> ST4[Integrations]
    ST --> ST5[Server & updates]
    ST --> ST6[Backups]
  end
  subgraph Installer[Installer app /m]
    H[Hoje] --> HJ[Job flow /m/servico/:id]
    A[Agenda]
    E[Estoque]
    PF[Perfil]
  end
  CP[Contractor panel /partner-panel]
```

Route list (Next.js App Router, locale prefix omitted; `ASSUMPTION`: locale lives in a cookie, not in the URL, so links stay short on WhatsApp):

| ID | Route | Screen | Source |
|---|---|---|---|
| S-00 | `/home` | Home: the short summary, first in the dock and the bottom bar | GUESS (owner, 28/12/2026) |
| S-01 | `/goals` | Goals — OKRs and weekly tasks | MOCKUP: Main |
| S-02 | `/goals/plan` | Planner weekly plan draft (approve tasks) | GUESS |
| S-03 | `/goals/review` | Friday review | GUESS |
| S-03a | `/goals/first-steps` | First steps: the launch plan as OKRs | GUESS (owner, 23/12/2026) |
| S-04 | `/orders` | Orders — KPI strip, pipeline, client drawer | MOCKUP: Market |
| S-05 | `/orders?tab=clients` | Clients table + segments builder | GUESS |
| S-06 | `/orders?tab=cases` | Cases (complaints, warranty) | GUESS |
| S-07 | `/orders?tab=price-test` | Price test analytics | GUESS |
| S-08 | `/orders?tab=follow-ups` | To follow up today | GUESS |
| S-09 | `/orders/new` | New lead form (sheet) | GUESS |
| S-10 | `/orders/quote/:id` | Quote calculator | MOCKUP: Quote |
| S-11 | `/jobs` | Schedule by installer and city/day | GUESS |
| S-12 | `/jobs/:id` | Job detail (owner view) | GUESS |
| S-13 | `/jobs?tab=stock` | Stock, consumables, tools issued | GUESS |
| S-14 | `/finance` | Finance — summary, ledger, P&L, payouts, taxes, Pix inbox, accountant package | GUESS |
| S-15 | `/team`, `/team/:id` | Team list and person card | GUESS |
| S-16 | `/marketing` | Marketing — city card, events, channels | MOCKUP: Billboard |
| S-17 | `/metrics` | Metrics — Lean Metrics + AI visibility | MOCKUP: Metrics |
| S-18 | `/social` | Social — calendar, composer, stats | GUESS |
| S-19 | `/partners`, `/partners/:id` | Partners B2B | GUESS |
| S-20 | `/mailing` | Mailing — templates, queue, log | GUESS |
| S-21 | `/reports` | Reports — journal and backups | MOCKUP: Log |
| S-22 | `/reports?tab=builder` | Report builder | GUESS |
| S-23 | `/reports?tab=ai-usage` | AI usage per user/day | GUESS |
| S-24 | `/settings/company` … `/settings/backups` | Settings tabs | MOCKUP: Settings (AI & notifications), Server (server & updates); rest GUESS |
| S-25 | `/partner-panel` | Contractor panel | GUESS |
| S-26 | `/m/hoje` | Installer — today's route and job flow | MOCKUP: Workshop |
| S-27 | `/m/hoje?chat=1` | Installer — work-only AI chat | MOCKUP: WorkshopChat (+ Workshop chat sheet) |
| S-28 | `/m/agenda`, `/m/estoque`, `/m/perfil` | Installer — agenda, stock, profile | GUESS |
| S-29 | `/login`, `/login/2fa`, `/reset` | Auth screens (static in Phase A) | GUESS |
| S-30 | `/offline` | PWA offline page | GUESS |

---

## 4. Navigation

### 4.1 Desktop (≥ 1024 px) — MOCKUP: all desktop files

- **Top bar** (dark `#26313B`; may become logo ink `#24302C` per `00_questions.md` Q9): left "CASA PRUMO" + section name; centre the section **dock** with Домой (H-01, owner and manager) and the 11 section icons in this order: Цели, Заказы, Монтажи, Финансы, Команда, Маркетинг, Метрики, Соцсети, Партнёры, Рассылки, Отчёты (coloured rounded squares, label under, white dot under the active one); right: cash `R$ 8.430` + today's change `+R$ 980` (green/red), `Пн 07/12 · спринт, день 12 из 60`, clock, **gear** → Settings.
  - Note: the brief (3.3) says "10 section icons", the mockups show 11 (Metrics added). Follow the mockups.
- **City tabs** under the top bar: Все города · Блуменау · Балнеариу-Камбориу · then locked future cities (Итажаи, Итапема; Main.dc also shows Флорианополис) greyed with a lock and a tooltip with the launch condition (`OKR от 0,7 — сейчас 0,53 · прибыль за спринт > 0`). City selection is global and persists across sections. `ASSUMPTION`: show only the next stage's cities (Itajaí, Itapema) as locked; Florianópolis appears once they launch.
- **RU | PT** switch at the right end of the city tab row.
- **Footer:** ПОМОЩЬ [F1] · ЧАТ С ИИ [F2] · ПРОСТОЙ ВИД [V] · ДЕМО-ДАННЫЕ · ЗАКРЫТЬ [ESC]. Esc closes the topmost drawer/sheet/chat, then returns to the role's home.
- **"Обсудить цифры"** pill at bottom-right opens the AI chat panel (right side, ~380 px).
- Keyboard: F1 help overlay, F2 chat, V plain view, Esc close, `/` focus search where a table has one.

### 4.2 Owner/manager on mobile (< 768 px)

- Window becomes full-screen; no background map (`ASSUMPTION`: map only ≥ 768 px, for speed on 4G).
- **Bottom tab bar:** Домой · Цели · Заказы · Монтажи · Финансы · Ещё, six equal buttons (H-01; a manager has no Финансы). "Ещё" opens a sheet with the other 7 sections + Settings + language + role switcher (demo).
- Top bar compresses to: section name, cash, gear. Sprint day moves into the Goals screen. City tabs become a horizontally scrollable chip row.
- Columns stack: **KPIs → main list → events/side cards**.
- The chat pill becomes a round button above the bottom bar.
- Tablet (768–1023 px): desktop shell, dock scrolls horizontally, side columns drop under the main column.

### 4.3 Installer app (phone) — MOCKUP: Workshop

- Own layout, language from the user's saved choice (the mockup copy is PT-BR; the current installer uses RU), light background, no dock, no city tabs.
- Header: title "Meus serviços", date + city (`seg, 07/12 · Balneário Camboriú`), `PT · RU` switch.
- **Bottom bar:** Hoje · Agenda · Estoque · Perfil. Round **Assistente** button above it, bottom-right.
- On desktop width the installer app renders centred at 420 px max (it is only used on phones; 1440 px check = centred column).

---

## 5. Shared components (used by many screens)

| Component | Spec | Seen in |
|---|---|---|
| Window | Light `rgba(238,241,244,0.9)` window over the blurred SC-coast map, rounded, subtle shadow | all desktop |
| Card | White, rounded, small-caps header (`ФИНАНСЫ · НЕДЕЛЯ 30/11–06/12`), optional right action | all |
| KPI tile | Label (small caps), big value, sub-line (target / delta) coloured by `good_direction` | Market, Billboard, Metrics |
| Progress bar KR | Title, `now / target`, bar, score `0,64`, confidence | Main |
| Event card | Coloured left border + type label + date + 1–2 lines + one action button. Types: НОВЫЙ ЛИД blue, ОПЛАТА PIX green, РИСК amber, ЖАЛОБА red, ОТЗЫВ 5★ gold | Billboard |
| Tabbed table | Tabs above, sortable columns, totals row, trend arrows, footnote with the formula | Billboard, Metrics, Log |
| Pipeline column / order card | Column title + count; card: `[BLU]`/`[BC]` (+ `· B2B`), client first name, job, quote R$, source/next step line | Market |
| Drawer | Right side 420 px (desktop) / full-screen sheet (mobile) | Market |
| Chat panel | Header "ИИ-помощник · Видит цифры этого экрана. Ничего не отправляет без вас", context line, Q/A bubbles, "Источник: …" line, 2–3 follow-up chips, input | all desktop |
| Status chip | Neutral / green / amber / red pill (`в работе`, `готово`, `ждём пропуск`) | Main, Market |
| Masked value | Phones `+55 47 9····-2218`, keys `••••a91f` | Quote, Settings |
| Toast | Bottom-centre, 3 s, for every demo action ("Черновик сохранён") | — |

---

## 6. Owner / manager screens

### S-00 Home — the short summary · `GUESS` (owner, 28/12/2026: «показывать всю краткую сводку, которую необходимо иметь перед глазами»)

Built in H-01. The owner and a manager land here. It is not a module of the role matrix: each block needs the view right of its section, and a closed section is not read at all. The contractor, the accountant and the installer keep the first page they have, which already is their summary (S-25, Finance → Сводка, Hoje).

- **Требует внимания** (urgent first, each line opens the place where it is settled): cases past their answer time · Pix without an order (with the sum) · finished orders waiting for payment (the sum for the owner; red from the day after the work) · payouts due within 3 days (red when late) · paid orders without the installer's pay · jobs of today and tomorrow without building access · clients to remind of a quote · new leads without a quote · open cases. Nothing to do: «Срочного ничего нет».
- **Figures:** cash now with today's change · income and profit of the month (both owner only) · leads this week · quotes waiting for an answer with their sum · conversion of the last 7 days with its counts (grey below 10 leads) · paid orders and average ticket of the sprint against their targets.
- **Монтажи сегодня:** time, work, installer, city, status; how many tomorrow. **Спринт:** day, average score, the three key results furthest behind an even pace. **Мои задачи недели:** the person's own open tasks.
- **One source:** the figures are counted by the sections' own functions (`src/features/home/summary.ts`), so Home and the section never differ. All cities together, as Goals. The server's health and backups stay in Settings and in the urgent Telegram messages.
- **States:** default loading / error; empty: "Сводка появится, когда в панели будут первые заказы."

### S-01 Goals — OKRs and weekly tasks · MOCKUP: Main · PHASE A

**Layout** (checked against the rendered mockup PDF): two columns on top, tasks full-width below.
- *Left — Sprint card:* `СПРИНТ 1 · 60 ДНЕЙ`, cities, day `12 из 60`, average OKR score `0,53` (target 0,7), the two launch conditions for Itajaí/Itapema with check/cross (`OKR от 0,7 — сейчас 0,53` ✗, `Прибыль за спринт — R$ 5.640` ✓), link "Карта городов". Below: *Finance week* card (revenue R$ 4.870, costs R$ 1.750, profit R$ 3.120).
- *Right — Sprint objectives:* 4 objective cards in a 2×2 grid (ЦЕЛЬ 1 · ЗАКАЗЫ … ЦЕЛЬ 4 · ЭКОНОМИКА), each with score and KR progress bars exactly as the mockup (7/25 paid orders, R$ 812 / R$ 750, 31% / 25%, 4/15 reviews, 2/5 partners, 9/30 ad leads, unit economics "нет"). Subtitle "Обновлено из заказов, отзывов и рекламы".
- *Below, full width — Tasks of the week `07–13/12`:* grouped by person (Iurii · владелец, Мастер · отец), each task with linked KR and status chip. Button **"План от Planner — черновик"** with sub-line "Planner готовит план по понедельникам в 07:30".

**Actions:** click KR → check-in sheet (value, confidence 1–10, comment) `GUESS`; click task → toggle status / edit; "+ задача" per person `GUESS`; Planner button → S-02; "Карта городов" → launch-rules sheet (stages, thresholds, editable by owner) `GUESS`; "Discuss" on any KR.
**Mobile order:** Sprint card → objectives → tasks → finance week.
**Empty:** no sprint → "Спринт не настроен · Создать спринт" (owner; opens S-03a), the tasks stay. **Error:** per card.
**Roles:** owner full; manager sees objectives and own tasks, no finance card; installer/contractor/accountant: no access.

### S-02 Planner plan draft · GUESS · PHASE A (static)
List of draft tasks (assignee, KR, due day, reason one line) with ✓ approve / ✎ edit / ✗ reject per row and "Одобрить все". Approved tasks appear in S-01. Empty: "Planner ещё не подготовил план. Следующий — пн 07:30".
Built in A-33: rows also show city and effort (PLANNER_AGENT §8); ✎ edits title, KR and due day; decided rows can be undone; approved tasks carry a "Planner" mark on S-01 (`tasks.source = planner_draft`). Header: run time, model from the "Planner reports" AI route and run cost from `ai_usage_daily`. **Roles:** owner only (`canApprovePlannerDrafts`, BACKEND §1 rule 8); the Goals buttons are hidden for other roles.

### S-03 Friday review · GUESS · PHASE A (static)
KR deltas for the week, 3 insights, one proposed experiment (links to S-17 Experiments), check-in form per KR in one list. Owner only.
Built in A-33: deltas show start → end of the reviewed week and the target; paid orders and average ticket are counted from orders, other KRs end at their Goals values. Insights follow PLANNER_AGENT §4.2 (fact → cause → action → KR). The experiment is the Metrics "experiment of the week" record. Check-ins: value and confidence 1–10 per KR plus one comment for the week (Phase B: `create_okr_checkin_draft`). Phase A keeps no check-in values, so the Goals bars do not move (the S-01 check-in sheet does not save either); Phase B writes `checkins` rows with their audit events and recomputes KR progress.

### S-03a First steps · GUESS · PHASE B (B-51c)
The launch plan (`docs/OKR.md`) as the owner asked for it: global objectives and key results only, no tasks. One section per sprint, the one under way first, then what is ahead, then the finished ones: name, state (идёт / впереди / завершён), dates, "Выполнено 3 из 7" and the progress in percent (the average of its objectives, the OKR score of S-01). Under it one card per objective: title, percent, and its key results with a done mark, value / target and a bar. A key result that waits for a third party reads "позже", takes no mark and counts nowhere; an objective made only of such ones stands last.
**Actions (owner):** tap a key result → the S-01 check-in sheet; "Изменить" shows the pencils and the "+" buttons (sprint, objective, key result: text in RU and PT-BR, who counts it, unit, target, "позже"); removing asks once more. **Empty:** the owner loads the ready plan from the first day of the sprint (10/01/2027 suggested) or creates a sprint of their own; a manager reads "Плана ещё нет". **Mobile:** one column.
**Roles:** owner full; manager reads; nobody else (a contractor's Goals keeps the current sprint only).

### S-04 Orders — pipeline and client drawer · MOCKUP: Market · PHASE A

**KPI strip:** ЛИДЫ ЗА НЕДЕЛЮ 14 (+3 к прошлой) · КОНВЕРСИЯ В СМЕТУ 36% (цель 25%) · СРЕДНИЙ ЧЕК · СПРИНТ R$ 812 (цель R$ 750) · ОПЛАЧЕНО ЗА СПРИНТ 7 из 25.
**Tabs:** Воронка · Клиенты · Кейсы · 1 · Тест цен · (`ASSUMPTION`) К дожиму сегодня (follow-ups) — the brief requires a "To follow up today" queue but the mockup has no tab; add it as the 5th tab with a count badge.
**Pipeline:** 6 columns — Новая заявка (3) · Смета отправлена (2) · Выезд назначен (1) · Монтаж в графике (2) · Сдано и оплачено (7, collapsed "ещё 6 заказов") · Потерян (2). Cards as in the mockup (Marcos, Patrícia, Studio Linha, Ana Ribeiro, Carlos, Helena, Juliana, Roberto, Fernanda, Lucas). New-lead card shows "Составить смету →". Button **+ Новая заявка** → S-09.
**Client drawer (Ana Ribeiro):** city · district; buttons WhatsApp · Смета · Pix-счёт; ЖК/адрес, пропуск в ЖК (status), стены/потолок, высота потолка, источник with campaign code, согласие на рассылки with date; order history (current order card with status, R$, "Новый клиент · первый заказ"); owner-only margin estimate `R$ 517 · 44%`; follow-up line "Напоминание клиенту: 08/12 в 10:00, если не ответит"; note. «Фото в портфолио и соцсетях» (C-03): the client's answer with the day, how it was given and who recorded it; «Изменить» for owner and manager asks what the client answered and how (WhatsApp, by phone, in person). C-29: «Изменить» next to the masked phone (owner and manager) opens a sheet with the current number masked, the new one and what follows from it; refusals (another client's number by name, a client changed by someone else meanwhile) show above the buttons. In the demo the number changes on the page only.

**Actions:** drag a card between columns (desktop) / "Переместить в…" menu (mobile, `ASSUMPTION`: no drag on touch); moving to *Потерян* asks the refusal reason (enum from Appendix A); moving to *Сдано и оплачено* without a payment shows the owner-override confirm (invariant 2), with a reason field (3–300 characters, B-14); when confirmed payments cover the order it is a plain confirm. With the database every move is saved on the server and refused moves show why in a toast (BACKEND §4.12). WhatsApp → opens `wa.me` link (Phase A: shows the link in a toast, does not navigate). Смета → S-10. Pix-счёт → sheet with a fake QR and copy-paste code. «Оплата получена» (owner only, B-27c-b; an order in «Монтаж в графике» with an amount, or with the database one that waits for its money) → sheet: «Осталось получить R$ … : оплачено … из …», method Наличные / Карта / Перевод, amount (prefilled with what is due, never more), date (today, not in the future), note; when the order has an open Pix QR, a line says it will be cancelled at the bank. After saving, the drawer shows «Получено R$ … из R$ …»; an order paid in full moves to «Сдано и оплачено». In the demo the payment stays on the page.
**Mobile:** KPI strip as a 2×2 grid; pipeline becomes a column selector (segmented control with counts) + vertical card list; drawer = full-screen sheet.
**Empty:** "Пока нет заявок. Добавьте первую или проверьте ссылку wa.me в рекламе · + Новая заявка".
**Roles:** owner full; manager full minus margin; others no access. Plain view: pipeline as one sortable table (status, city, client, job, R$, source, next step).

### S-05 Clients + segments · GUESS · PHASE A
Table: name, city, district, source, orders, LTV, last order, consent ✓/✗, tags. Filter bar = segments builder (last order month, birth month, city, service type, spend range, tags, consent). Selected segment → "WhatsApp-рассылка" (goes to S-20 with the segment; only consented clients counted, the rest shown as "без согласия: N"). Row → client drawer (same as S-04). LGPD actions in the drawer menu: "Экспорт данных клиента", "Удалить по запросу" (owner, confirm) — Phase A shows the confirm only.

### S-06 Cases · GUESS · PHASE A
List of complaints/warranty cases: client, order, type, opened, SLA due (red when overdue), owner, status. Case sheet: description, photos, timeline, resolution, one-tap "Написать в WhatsApp" (PT-BR template). Demo: Rafael "штора задевает подоконник", SLA 24 h (from Billboard).
Built in A-21: answer time 24 h for a complaint, 72 h for warranty (setting in Phase B); open and past it = red «просрочено», under 6 h left = amber. «Написать в WhatsApp» logs the message and moves an open case to «В работе»; «Закрыть кейс» requires the resolution. B-20: «+ Кейс» (owner and manager) opens a case on an order (Заказ, Тип Жалоба / Гарантия, Что случилось); with the database the answer time comes from `cases.rules`, the WhatsApp answer and the close are saved and journalled, and the timeline is read from the journal. The tab label shows the open count («Кейсы · 1») for the selected city. Demo cases in `src/demo/cases.ts`.

### S-07 Price test · GUESS · PHASE A
Table per price step (Base, +20%, +40%, +60%, B2B): quotes sent, accepted, conversion, average ticket, "дорого" refusals %. Highlight the "ceiling" step (too-expensive > 50% with ≥ 30 quotes) — greyed with "мало данных" below n. Active step of the week selector (owner).
Built in A-21: rows come from the orders (`quotes.price_step_id` per order in `src/demo/price-test.ts`): accepted = installation scheduled or paid, refused = lost, the rest is waiting. Conversion = accepted ÷ sent; average ticket over accepted quotes; «дорого» = share of refusals. Ceiling = ≥ 30 quotes and «дорого» > 50% of refusals. The week's step is kept on the device and prices new B2C quotes (S-10 chip); quotes with a saved draft keep their step.

### S-08 To follow up today · GUESS · PHASE A
Queue of due follow-ups: client, quote R$, sent date, kind (+24 h retorno / +72 h último), prepared PT-BR text preview, button **Открыть WhatsApp** (marks as sent_marked) and "Клиент ответил" (cancels the rest). Empty: "На сегодня всё дожато".

### S-09 New lead · GUESS · PHASE A
Sheet form: phone (dedupe hint "Клиент уже есть: Ana Ribeiro"), name, city, district/condo, task, source, campaign code (auto-parsed from pasted wa.me text "(IG03)"), photos, consent checkbox with date. Save → card appears in "Новая заявка".

### S-10 Quote calculator · MOCKUP: Quote · PHASE A

**Header card:** `СМЕТА · ЧЕРНОВИК`, client + job, city · source · "действует 7 дней", chip "Ступень цены недели: База".
**Items table:** service, qty, unit price, sum (TV + cable R$ 380, roller blind R$ 150, travel BC Monday R$ 0); "+ Добавить позицию" (service picker from the price list); modifier toggles: high ceiling > 3,2 m +30%, porcelain +R$ 80 per point, urgent +25%.
**Total:** "Итого для клиента R$ 530"; amber warning "Чек R$ 530 ниже цели R$ 750 на R$ 220" + upsell chips (shelves & mirrors up to 5 points R$ 250 → R$ 780; combo Apartamento Novo R$ 1.190). Tapping a chip adds it and recalculates.
**Message to client (PT-BR):** editable text from the template; toggle "Напомнить клиенту через 24 и 72 ч, если не ответит" (on by default).
**Buttons:** PDF на португальском (Phase A: opens a static PDF preview page) · Отправить в WhatsApp (Phase A: shows the wa.me link) · Сохранить черновик.
**Right column:** МАРЖА ЗАКАЗА "Видно только владельцу" (revenue, installer 40%, consumables, travel, ads channel, tax estimate, margin `R$ 253 · 48%`, and the margin with the upsell); client card (masked phone, city, source, consent).
**Validation:** qty ≥ 1, at least one item to send; B2B client → B2B prices and no price-step chip.
**Mobile:** items as stacked rows, total + warning sticky at the bottom with the two main buttons; margin card collapsed under "Маржа (только вы)".
**Roles:** owner full; manager without margin card.

### S-11 Jobs — schedule · GUESS · PHASE A
Week grid: rows = installers, columns = days, cells = job chips (time, city code, client first name, building-access dot). Filter by city (global tabs). Day view on mobile (list by time). Click → S-12. Shows installer load `13 из 18 слотов` (matches Metrics). Empty day: "Свободно".
Slots (built in A-22a): 3 per installer per working day — before 12:00, 12:00–16:00, from 16:00 — Mon–Sat, so 18 a week for one installer; load = booked ÷ slots. Only a job that has not started can be moved (to a free slot) or reassigned. KPI strip: week load, today's jobs, Pix awaited, upcoming jobs without building access. Demo week in `src/demo/jobs.ts`; the installer agenda (S-28) is derived from it.

### S-12 Job detail (owner) · GUESS · PHASE A
Order summary, brief for the installer, checklist, timestamps (start 09:02, finish, duration 2 h 10 min), before/after photo thumbnails, consumables used, Pix status, review-request status. Actions: reassign installer, reschedule, open order.

### S-13 Stock & tools · GUESS · PHASE A
Two tabs: *Расходники* (item, unit, on hand, min, cost; low-stock rows amber) and *Инструменты* (tool, serial, issued to, issued/returned dates). Action "Выдать" / "Вернуть" sheet.

### S-14 Finance · GUESS · PHASE A
Tabs: **Сводка** (KPI strip: cash balance, revenue month, costs month, profit, taxes estimate; mini P&L) · **Операции** (ledger table: date, type, category, method, amount, order link, receipt clip; "+ Операция" sheet with receipt upload) · **P&L** (period selector; breakdown by city / channel / installer / service) · **Выплаты** (payouts: person, period, accrued, status due/paid, proof) · **Налоги** (regime card MEI → DAS fixed; every number labelled "оценка — уточнить у бухгалтера") · **Pix без заказа** (unmatched payments inbox → "Привязать к заказу") · **Пакет бухгалтеру** (month, PDF + CSV preview, "Отправить после проверки" → owner approval).
Demo numbers must agree with S-01 (week revenue R$ 4.870) and the cash in the top bar (R$ 8.430).
**Roles:** owner full; accountant read-only + exports; installer sees only own payouts in the installer app; manager none.

### S-15 Team · GUESS · PHASE A
List: photo, name, position, grade (Júnior/Pleno/Sênior), monthly target progress, status. Person card: skills matrix (confirmed by N paid 5★ jobs), monthly target, stats (orders, revenue, average ticket, rating, punctuality, rework), pay model, tools issued. Rankings hidden by default (setting). Owner only (person sees own card in the installer app → Perfil).
Built in A-29: read-only. Photo is an initials tile in Phase A. Stats are month to date from verified events only; rating is the average of confirmed review stars, punctuality and rework are whole percents of jobs done. A skill is confirmed by `skillConfirmJobs` (3) paid 5★ jobs of its type. Pay model shows its type and start date only (rate in Settings → Company, A-28; payouts in Finance → Выплаты). Rankings: `showRankings` false keeps the seed order with no places; true would place people with stats by jobs done. Contractor and accountant have no grade, target or stats.

### S-16 Marketing — channels and events · MOCKUP: Billboard · PHASE A
Period chip "Прошлая неделя · 30/11–06/12".
- *Left:* city card БЛУМЕНАУ · НЕДЕЛЯ (лиды 9, конверсия 33%, средний чек R$ 845, CAC R$ 100); САЙТ · GA4 (визиты 212, клики в WhatsApp 17, конверсия 8,0%); "Показать на карте".
- *Centre — События:* the five events (new lead Marcos IG03; Pix R$ 980 Beatriz; risk KR reviews 4/15; 5★ Fernanda; complaint Rafael) each with one action.
- *Right — tabs Каналы · Кампании · Соцсети:* channel table (spend, leads, в смету, orders, revenue, CAC, ROAS) with total row for Blumenau; footnote with the CAC formula and attribution rule.
Actions: event button opens the related record; channel row → campaign drill-down; period selector (week / sprint / 30 days).
Built in C-01: tab «Кампании» with real campaigns (with the database): "+ Кампания" (name, channel, suggested code, city, contractor), and a sheet per campaign with the ready WhatsApp link, a UTM link for a page of the site, "Закрыть кампанию" / "Открыть снова" (docs/UTM.md). The lead count is of all time there.
Built in C-04: on the same tab "Внести расход" (campaign, day, amount, optional views, clicks and conversations; goes on to the next running campaign) and "Загрузить CSV" (Meta Ads Manager or Google Ads: columns, campaigns, check, then load); columns "Расход, всего" and "Цена лида"; a freshness line per channel; the last 14 days of spend in the campaign's sheet, each open to correction.
Roles: owner, manager (both create and close campaigns, C-01, and enter spend, C-04); contractor → S-25 instead.
**«Портфолио» (`/marketing/portfolio`, C-03):** link at the top of Marketing. Finished works whose client answered «да, без имени и адреса», after-photos only, newest first, filtered by the city tabs: job title, city, day, order number; never the client's name, district or address. Two counts for the whole company: works with photos before and after (the figure for KR P1.2, docs/OKR.md) and finished works without consent. «Скачать» on each photo for the owner only (a JPEG, journalled); the manager sees the portfolio. *Empty:* why there is nothing yet and when a work appears.

### S-17 Metrics — Lean Metrics · MOCKUP: Metrics · PHASE A
**Tabs:** Воронка и главная метрика · Каналы · Юнит-экономика · Тревоги и пороги · Эксперименты. **Period:** Сегодня · 7 дней · Спринт · 30 дней · Период….
Main tab blocks, all from the mockup: OMTM hero (Заявка → согласованная смета 36%, +7 п.п., `5 из 14`, target 25%, alert below 20%, split by channel, trend chart with target and alert lines); open alerts (3: CAC Meta threshold, Meta dialog cost anomaly, Direct bot anomaly) with Открыть / Обсудить / Создать эксперимент; funnel for 7 days (31 → 14 → 11 → 5 → 4 → 3) with the "biggest loss" sentence; leading indicators (6 tiles); channels table; AI visibility card (0 из 56, per assistant, competitors, readiness checklist, "План канала", "Ответы ассистентов"); experiment of the week (hypothesis, metric, guardrail, dates, Запустить / Изменить); unit economics; data-source freshness strip.
Built in C-07: «Каналы» and «Юнит-экономика» on real data: ad spend and CAC per channel and blended, the sprint's average margin and margin ÷ CAC, each with the orders behind it; grey with «мало данных» below 10 (BACKEND §20.1). The manager sees no margin.
**Note:** the mockup checks ChatGPT, Gemini, Perplexity, Claude; the brief (5.7) lists ChatGPT, Gemini, Perplexity, Copilot. Phase A follows the mockup; the engine list is a setting.
**AI visibility card (C-21, free manual part):** with the database the figures are the newest month's phone checks («n из d ответов», grey below 10 answers), per assistant, the month before for the trend, the companies named besides us, and the readiness checklist: the owner taps an item to mark it with today's date, Google reviews are counted against KR S3.1. «Записать проверку» (whoever may edit Marketing) opens a form for the phone: assistant, question with «Скопировать», named or not, place, other companies, excerpt, screenshot; after a save it moves on to the next question not yet asked this month. «Ответы ассистентов» lists the answers with their screenshots; a wrong record can be put away. Before the first check the card says so and shows no figures. The mockup's goal line («2 из 14 к 24/01») is left out: no key result holds it.
**Mobile:** OMTM → alerts → funnel → leading → the rest; tables scroll horizontally with the first column sticky.
**Roles:** owner, manager; contractor sees only their channels (S-25).

### S-18 Social · GUESS · PHASE A
Tabs: **Календарь** (month grid, post chips by network colour, drafts dashed) · **Новый пост** (networks multi-select: Instagram, Facebook, Google Business, TikTok, YouTube; text PT-BR; media; schedule; per-network warnings, e.g. "TikTok: только приватно до аудита") · **Статистика** (per post: views, likes, comments, saves, shares; followers trend). Connected accounts list with status ("Google Business: ждём доступ к API").
Built in A-32: tabs live in `?tab=` (calendar default, `compose`, `stats`); the calendar opens on December 2026 (month grid on desktop, a list of the month's days with posts on phones), a post opens a drawer with text, media and stats. One company profile per network serves both cities, so the city tabs do not filter (as Marketing → Соцсети). The composer creates one post per selected network; errors stop scheduling (no network, no text, text over the network's limit, Instagram without media, TikTok/YouTube without video, a client photo without consent, a past time), warnings come from the account's limit (Google Business waits for API access and is posted by hand from a reminder, TikTok private until the audit, YouTube upload quota). Text limits are `ASSUMPTION` until D5 checks the official API docs. A draft needs a network and a text. Stats: the week 30/11–06/12 per network equals Marketing → Соцсети (posts and reach), per-post views, reach, likes, comments, saves, shares and engagement (interactions ÷ reach), followers by week (the Google profile has none). Account status comes from Settings → Интеграции (mock until the `.env` names are set). Who composes follows the edit cell of the Social row of the role matrix: the owner; the manager reads (A-28b). Built in A-34b: a content contractor (a contractor whose `work` includes `content`) opens Social with the calendar and the stats of the posts they made (`SocialPost.authorId`), read-only: no «Новый пост», no accounts card, no followers, week figures of own posts only, media without the client's name. Everything is read through `socialFor(viewer, posts)` (`src/features/social/access.ts`); an ad contractor, the installer and the accountant get nothing.

### S-19 Partners · GUESS · PHASE A
Table: partner (Studio Linha …), type (designer / architect / curtain shop / store / factory), status (prospect / active / paused), orders, revenue, commission. KR strip "Партнёры 2 / 5". Card: contacts, contract terms, B2B price list link, orders. Action "+ Партнёр".
Built in A-30: "orders" are the non-lost orders of the clients whose `partner_id` is the partner; "revenue" is ledger income for those orders (cash basis, equals the Finance "B2B partners" channel); "commission" is the contract rate (`commission_bp`), accrual and payout come in Phase B. The KR counts active partners in all cities (the OKR is company-wide); the city tabs filter the table only. The card shows the B2B column of the quote price list instead of a link. "+ Партнёр" adds a prospect; only the owner sets terms (`canEditPartnerTerms`). **Roles:** owner and manager.

### S-20 Mailing · GUESS · PHASE A
Tabs: **Шаблоны** (code, PT-BR body with `{nome}`, `{promo}`, preview) · **Очередь** (segment → prepared chats; bulk mode "Открыть следующий чат" one by one; counters prepared / opened / sent marked; non-consented clients excluded with a count) · **Журнал отправок**. Warning banner: "Только ссылки wa.me. Массовой автоматической отправки нет."
Built in A-31: the segment arrives from S-05 as URL parameters (`segmentToParams`); the queue shows it as chips and counts clients without consent as "без согласия: N — не попадут в очередь" (the segment is read with any consent, the queue takes consented clients only, even with `consent=no` in the URL). Without parameters the queue is all clients and the screen opens on Шаблоны. A chat goes prepared → opened ("Открыть чат" / bulk "Открыть следующий чат", Phase A shows the wa.me link in a toast) → sent marked ("Отправил", only after opening). The log keeps both actions, newest first; seed: the REVISAO campaign of 04/12. Templates are read-only in Phase A. **Roles:** owner and manager (role matrix). Demo in `src/demo/mailing.ts`, rules in `src/features/mailing/logic.ts`.

### S-21 Reports — journal and backups · MOCKUP: Log · PHASE A
Four backup cards (last full copy today 03:00 142 MB OK; WAL lag 2 min; last restore test 06/12, next 03/01; offsite copy encrypted, retention 7d/4w/12m). Journal for Monday 07/12/2026, 11 entries, filters (people, sections, action types), "Скачать журнал за день (.csv)", columns time / who / section / action / details / channel. Footnote about immutability and masking. Tabs `ASSUMPTION`: Журнал и копии · Отчёты (S-22) · Расход ИИ (S-23).
**Roles:** owner only.

### S-22 Report builder · GUESS · PHASE A (static)
Type (P&L, orders, channels, contractors, installers), period, city → preview table → PDF / CSV. Optional "Комментарий Planner" (disabled until Phase E).
Built in A-25b: periods are the Finance periods (week, month, sprint); "PDF" is a printable page (`/print/report`) saved through the browser's print dialog (no PDF library in Phase A); the contractors report offers only the Marketing campaign week, the only period campaign figures exist for (a report never shows figures of one period under another period's label). **Roles:** owner and accountant (exports).

### S-23 AI usage · GUESS · PHASE A
Table per user per day: questions, tokens in/out, cost, refused by filter; month total vs daily cap.
Built in A-25b from the same rows as the Settings AI spend (`src/demo/ai-usage.ts`; December R$ 14,20, cap R$ 10, max day Fri 04/12) and the installer's 8 of 20 questions today. **Roles:** owner only.

### S-24 Settings · MOCKUP: Settings, Server · PHASE A
Opened from the gear. Tabs: Компания · Пользователи и права · ИИ и уведомления · Интеграции · Маркетинг · Сервер и обновления · Резервные копии. Banner "Изменять может только владелец".
- **ИИ и уведомления** (MOCKUP: Settings): AI connections table (DeepSeek Flash, DeepSeek Pro, Claude (отчёты)) + edit form (type, endpoint, write-only key, model, daily cap, Проверить подключение, Сохранить); routing table (use case → model → fallback); AI spend line; Telegram bot (token, recipients with link status, Отправить тест); notification rules table (14 events × recipients × frequency × time, urgent flags), timezone + quiet hours line.
- **Сервер и обновления** (MOCKUP: Server): reboot-required banner; version card (v0.3.2 installed, v0.4.0 available, release notes, Проверить / Установить / Вернуть прошлую версию; password re-entry note); last update steps; health tiles (CPU, RAM, disk, latency); services table; update history; alerts footnote. Built in A-27. Tile colours follow the alert limits of BACKEND §19; the latency tile has no limit there, so `ASSUMPTION`: amber from 500 ms p95 or 1% errors, red from 1 s or 5% errors.
- **Компания** `GUESS`: legal data, CNPJ, logo, cities and stages with launch rule, working hours and holidays (C-02), target average ticket (R$ 750), price list & price steps, modifiers, travel fees by city/weekday, pipeline statuses, tax regime, pay models. «Шаблоны замеров» (C-06, owner, with the database): the fields an installer measures for curtains and blinds, a TV mount and furniture assembly: names in Russian and Portuguese, unit (mm, cm, m), order, add and remove; the phone's form reads them from C-08.
- **Пользователи и права** `GUESS`: users table (name, role, position, status, 2FA, last login), invite, deactivate (never delete); permission matrix role × module × view/edit/export; devices list. Built in A-28b; the matrix is read from `src/lib/permissions.ts` (`moduleAccess`, `accessScope`) and is read-only until Phase B. The manager changes Goals (own tasks), Orders, Jobs and Mailing (PLANNER_DEV §4: clients, orders, schedule, client messaging) and Partners without contract terms (A-30), and only reads Marketing, Metrics and Social (A-28b review; B-12c lets the owner narrow these rights, not widen them); `ASSUMPTION`: the contractor ticks off own tasks; exports exist for Finance, Reports and a client's LGPD data (Orders); the owner role cannot be invited and the owner cannot deactivate themselves. B-12a: with the real sign-in the users table comes from the database (real 2FA state); an invite shows a copyable one-time link (7 days, also mailed) that opens `/invite` to set the password, «Новая ссылка» for an invited person, a contractor's work (ads / content) in the invite; B-12b: «Сбросить 2FA» (with a confirmation) and «Выйти везде» on a staff member's row, never on an owner's; the devices card lists staff devices (browser, address, last activity) with «Выйти на устройстве»; owners' own devices stay on «Безопасность». B-12c: «Изменить роль» on a staff member's row (role, position, a contractor's work; an installer with an unfinished visit keeps the role until it is finished); the matrix cells the owner may change are buttons (a cell can be switched off and back on up to the defaults, never above them), a changed cell is marked «изменено», and «Вернуть по умолчанию» (with a confirmation) restores every cell; the owner's column and Settings are fixed; the dock follows the saved matrix. In the demo the matrix stays read-only.
- **Маркетинг** (C-21): «Вопросы для ИИ-ассистентов»: the questions we ask ChatGPT, Gemini, Perplexity and Claude, with city, service, language and who asks. An empty list offers the 14 starting ones; a question is added, reworded or no longer asked, never deleted. In the demo the list is only shown.
- **Интеграции** `GUESS`: one row per adapter (Banco Inter, Meta, Google Ads, GA4, Google Business, ManyChat, TikTok, YouTube, SMTP) with status "Мок · ждёт ключи" and the env variable name to set — never a secret field in Phase A. Built in A-28b; variable names in `.env.example` (`ASSUMPTION`: names chosen here, Phase B adapters keep them).
- **Резервные копии** `GUESS`: same cards as S-21 + schedule, retention, "Проверить восстановление сейчас". Built in A-27 with a table of the latest runs; retention can only be raised above BACKEND §9 (7/4/12); the full backup can be moved between 00:00 and 03:00 only, so it and its alert finish before the night reboot (04:15) and the update check (04:30); runs are append-only, and the panel has no delete and no restore of the live database (that follows `RUNBOOK_RESTORE.md`).
**Roles:** owner only.

### S-25 Contractor panel · GUESS · PHASE A
For an ad specialist: KPI strip (spend, leads, quotes, orders, revenue, CAC, ROAS for own campaigns), campaigns table, own tasks, "Скачать отчёт". No client names or phones, no company finance. Content contractor sees Social calendar for own posts.
Built in A-34a: the contractor lands on `/partner-panel` ("Моя панель" first in the dock and the bottom bar, then Goals for own tasks); Marketing, Metrics and Reports stay closed to them, because those show every channel and company totals. Figures are the Marketing week 30/11–06/12 and follow the city tabs; each campaign carries `contractorId`, and its quotes, orders and revenue add up to the Meta and Google Ads rows of S-16 (orders attributed by the campaign code in the wa.me link). The panel reads only through `contractorPanelFor(viewer, contractorId, city)` (`src/features/contractor/panel.ts`): own panel for a contractor, any contractor's for the owner (preview from Marketing, "Панель подрядчика"), nothing for other roles; fields are copied one by one, so no client, phone or company figure can reach it. Tasks are read-only here and ticked off in Goals. "Скачать отчёт" is a CSV of the shown campaigns and totals (`src/lib/csv.ts`). The content contractor's Social view is A-34b, after S-18 (A-32). Built in A-34b: what the panel shows follows the contractor's `work`: campaigns, KPIs and «Скачать отчёт» for ads; for content, own posts (published, views, reach, scheduled and drafts, what comes next) read through `contractorPostsFor(viewer, contractorId, posts, today)`, and a way to the Social calendar. Own tasks for both. The owner picks whose panel to preview (`?c=`). The demo switcher has one entry per contractor («Подрядчик · реклама», «Подрядчик · контент»). **Roles:** contractor (own), owner (preview).

### S-29 Auth (static in Phase A) · GUESS
Login (email, password), 2FA code from Google Authenticator (every user, owner decision 13/12/2026), password reset, "Новое устройство" notice. Real in Phase B.

**Безопасность** (`/account`, every role; installers `/m/seguranca` from Perfil) `GUESS`, B-09b-1: «Ваши устройства» (current first; «Выйти» on another; «Выйти на всех других устройствах» with a confirm dialog) and «Смена пароля» (current, new, repeat, Google Authenticator code or backup code; signs out every other device). Linked from the owner footer and the mobile «Ещё» sheet.

### S-30 Offline · GUESS
"Нет сети. Последние данные от 17:42" + cached Hoje for installers (`LATER`: real offline in Phase B).

---

## 7. Installer app (mockup copy in PT-BR; every string also in RU)

### S-26 Hoje — route and job flow · MOCKUP: Workshop · PHASE A
- Header "Hoje · 3 serviços", "rota por BC".
- **Current job card** `09:00 · SERVIÇO 1 DE 3`: Beatriz · Ed. Mar Azul, apto 1204, Centro, Balneário Camboriú; access chip "Portaria liberada"; Serviço / Teto / Fixação lines; checklist (Aspirador ligado ao furar, Proteção no piso e propés, Fotos antes e depois).
- **Flow (one big button at a time, ≥ 48 px):**
  1. **Cheguei ao cliente, iniciar serviço** (C-08; "Iniciar serviço" in the mockup) — "Registra o horário de início no seu cartão" → state "No cliente desde 09:02 · em andamento"; before-photos prompt.
     - **«Произвести замеры»** (C-08), from the start to the finish, never needed for Finish: the order's measurements and «Новый замер» → job type (guessed from the order's title) and place («Sala, janela 1») → one field at a time: name, value, unit mm / cm / m, the millimetres it makes, «Сохранить и дальше» (Enter), «Назад», «Пропустить», note and photo. The value stored last stays on top and opens again with a tap. Before the start and after the finish the button only shows what was measured.
  2. **«Можно показать фото этой работы?»** (C-03), above the finish button: the phrase to say to the client, always in PT-BR, and the answers «Нет» / «Да, без имени и адреса». Nothing is preselected and it never blocks Finish; without an answer the photos stay private. If the client declined at the office, the card says so instead of asking, and only the owner or a manager can change it.
  3. **Finalizar serviço** — requires ≥ 2 after photos (setting) and the checklist; consumables used (optional quick picker).
  4. **Pix para Casa Prumo R$ 980,00** — QR + copy code, "Aguardando pagamento…". Phase A: button "Simular pagamento (protótipo)".
  5. **Pago via Pix · R$ 980,00** — "Serviço concluído em 2 h 10 min · tempo registrado"; button **Pedir avaliação no WhatsApp** ("Mensagem pronta com o link da avaliação no Google"); "Próximo serviço".
- **DEPOIS:** next jobs (14:00 Cláudia, persianas 3 janelas, Pioneiros, "Portaria pendente"; 16:30 Thiago, TV 55", Ariribá).
- **Monthly target strip:** "Meta do mês · Pleno" + `11 / 30 serviços` (the mockup's `{{xpText}}` binding = this text; no XP wording).
- States: *empty* "Sem serviços hoje. Veja a Agenda"; *error* "Sem conexão. Mostrando dados das 07:00" with retry; *Pix error* "Não foi possível gerar o Pix · Tentar de novo · Receber em dinheiro/cartão (avisar o dono)".

### S-27 Assistente (work-only chat) · MOCKUP: Workshop + WorkshopChat · PHASE A
Bottom sheet: title "Assistente", subtitle "Só sobre o seu trabalho: serviços, agenda, meta, pagamentos e materiais"; demo Q/A (December payouts R$ 2.420, payout 05/01, 19 jobs left) with source line; off-topic question → fixed refusal; quick chips **Agenda de amanhã · Materiais do próximo serviço · Quanto falta para a meta** (deterministic answers); quota line "8 de 20 perguntas hoje". Note: `WorkshopChat.dc.html` is a 736-byte stub — the chat content lives in `Workshop.dc.html`.

### S-28 Agenda · Estoque · Perfil · GUESS · PHASE A
- **Agenda:** next 7 days list by day, job chips with time, district, access status.
- **Estoque:** materials and tools issued to me; "Usei no serviço" quick log; low items flagged.
- **Perfil:** grade, skills (confirmed ✓), monthly target, this month's stats, my payouts (accrued, next payout date), language, sign out. No other people's data, no company figures.

---

## 8. Role × screen visibility (Phase A must enforce it in navigation)

| Screen | Owner | Manager | Installer | Contractor | Accountant |
|---|---|---|---|---|---|
| Home S-00 | ✓ | ✓ (no money) | — | — | — |
| Goals S-01–03 | ✓ | own tasks | — | own tasks | — |
| First steps S-03a | ✓ | view | — | — | — |
| Orders S-04–09 | ✓ | ✓ (no margin) | — | — | — |
| Quote S-10 | ✓ | ✓ (no margin) | — | — | — |
| Jobs S-11–13 | ✓ | ✓ | own via /m | — | — |
| Finance S-14 | ✓ | — | own payouts via /m | — | read + export |
| Team S-15 | ✓ | — | own via Perfil | — | — |
| Marketing S-16 | ✓ | ✓ | — | via S-25 | — |
| Contractor panel S-25 | preview | — | — | own campaigns | — |
| Metrics S-17 | ✓ | ✓ | — | own channels via S-25 | — |
| Social S-18 | ✓ | ✓ | — | content contractor: own posts | — |
| Partners S-19 | ✓ | ✓ | — | — | — |
| Mailing S-20 | ✓ | ✓ | — | — | — |
| Reports S-21–23 | ✓ | — | — | own report | exports only |
| Settings S-24 | ✓ | — | — | — | — |
| Installer app S-26–28 | preview | — | ✓ | — | — |
| AI chat panel | ✓ | ✓ | work-only S-27 | own campaigns | — `ASSUMPTION` |

---

## 9. Demo data set (single source for Phase A)

All screens read from one seed so numbers agree. Anchor date **Mon 07/12/2026, 17:42**, sprint 1 day 12 of 60 (started 26/11/2026). Cities: BLU and BC launched; Itajaí, Itapema locked.

| Entity | Demo values (invented, LGPD-safe) |
|---|---|
| People | Iurii (owner), "Мастер 1 / Mestre" (installer, father, Pleno, PJ 40%), two demo contractors, "Ads freelancer" and "Content freelancer" (video for social media, A-34b), one demo accountant |
| Clients / orders | Marcos, Patrícia, Studio Linha (B2B), Ana Ribeiro, Carlos, Helena, Juliana, Roberto, Fernanda, Lucas, Beatriz, Cláudia, Thiago, Rafael (+ 6 paid orders to reach 7 paid) · order numbers #0142, #0143 |
| Money | Cash R$ 8.430 (+R$ 980 today); week 30/11–06/12 revenue 4.870 / costs 1.750 / profit 3.120; sprint profit 5.640; avg ticket 812 |
| Funnel 7 days | 31 dialogs → 14 leads → 11 quotes → 5 agreed → 4 paid → 3 reviews |
| OKRs | as S-01 |
| Channels | as Billboard (Blumenau week) and Metrics (all cities, 7 days) — two different scopes; keep both |
| Journal | the 11 entries of Log.dc for 07/12 |
| Installer | 3 jobs today in BC; 11/30 jobs in December; R$ 2.420 to receive, payout 05/01 |

Known inconsistency to keep or fix in the seed (`ASSUMPTION`: keep as in mockups, they are different periods/scopes): Market shows conversion 36% (sprint KPI) while Main shows 31% (since sprint start 49 leads, 15 agreed). Unit-economics margin `R$ 357 · 44%` vs Ana's order `R$ 517 · 44%` — both fine (average vs single order).

Phones are fake and masked (`+55 47 9····-2218`); addresses are invented building names.

---

## 10. Assumptions and open points (reconcile with `00_questions.md`)

| # | Assumption used here | Where |
|---|---|---|
| A1 | Screens without mockups are specified lighter and marked `GUESS` | S-02/03, 05–09, 11–15, 18–20, 22–25, 28–30 |
| A2 | Phase A has a demo role switcher in the top bar, no login | §2 |
| A3 | Installer app is a separate phone layout under `/m` | §4.3, §7 |
| A4 | Seeded languages per role (§2); the user's saved choice always wins (decided, Q4) | §2 |
| A5 | `?state=loading|empty|error` forces screen states in Phase A | §1 |
| A6 | Locale in a cookie, not in the URL | §3 |
| A7 | Background map only at ≥ 768 px | §4.2 |
| A8 | "To follow up today" is a 5th Orders tab (no mockup) | S-04, S-08 |
| A9 | Locked city tabs show only the next stage (Itajaí, Itapema) | §4.1 |
| A10 | No drag-and-drop on touch; "Переместить в…" menu instead | S-04 |
| A11 | Accountant has no AI chat | §8 |
| A12 | Mockup demo numbers stay as they are even where scopes differ | §9 |

Open points for the owner:
1. Dock: 11 icons — resolved (Q8), the brief now says 11.
2. AI visibility engines: Claude (mockup) vs Copilot (brief).
3. Manager role: does it see ad spend and Metrics? (assumed yes)
