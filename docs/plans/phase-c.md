# Phase C — execution plan

> **Кратко (RU).** План фазы C «Маркетинг и метрики»: 30 небольших задач в 10 волнах, не больше 3 параллельно. Первыми, до старта 60-дневного спринта 10/01/2027, идут то, что помогает получать заявки и считать ключевые результаты: кампании с кодами и ссылками wa.me, рабочие часы и праздники, согласие клиента на фото и портфолио, расходы на рекламу вручную или из CSV, CAC по каналам, защита целей в базе, замеры с лазерной рулеткой и приём данных бота ManyChat на заглушке. Потом: реестр метрик, ночные значения, воронка, тревоги, панель подрядчика, отчёты, подключение API Meta, Google Ads, GA4 и ИИ-ассистентов (сначала на заглушках). Всё строится без домена, CNPJ и счёта Inter; платные сервисы и аккаунты включаются только по твоему решению (§4). План и все 9 решений утверждены тобой 27/12/2026; в тот же день ты добавил две задачи: смена телефона клиента (C-29) и удаление клиента по его запросу (C-30).

Status: **approved by the owner on 27/12/2026**, with the recommendations of §7 on all nine decisions. C-29 and C-30 added on the owner's word the same day. Prices checked on 27/12/2026.

Sources: `docs/06_roadmap.md` §5 (epics C1–C7), `docs/BACKEND.md` (§2 Marketing / Metrics / AI visibility tables, §10 files, §11.1 views, §16.3 notifications, §20 Lean Metrics, §21 ManyChat, §22 AI visibility), `docs/PLANNER_DEV.md` §2 and §5, `docs/03_screens.md` S-16, S-17, S-22, S-24, S-25, `docs/OKR.md`, `docs/plans/phase-b.md` §7 (gaps), ADR 0011.

---

## 1. Rules for Phase C work

- Same workflow as Phase B (`phase-b.md` §1): one task = one thread = one branch = one small PR (up to a day), Conventional Commits, CI green, `CHANGELOG.md` and docs in the same PR, squash-merge on the owner's word.
- At most **3 tasks in parallel**, never two that edit the same folder. Schema PRs may run in parallel; the one merged second renumbers its migration.
- 🔍 = a separate review thread checks the PR against `docs/BACKEND.md` before merge (money figures, permissions and RLS, webhooks, personal data, exports).
- ⏸ = needs the owner first (an account, an approval, a purchase, a key).
- **Every external service starts on a mock** behind an adapter with recorded payloads, selected by configuration, as Inter and Telegram in Phase B. A missing key never breaks a screen: the row shows «Мок · ждёт ключи» (S-24 «Интеграции»).
- **Manual first.** Each external number (ad spend, site visits, assistant answers) can be typed or imported from a CSV before its API exists, so the sprint's figures do not wait for an approval.
- No paid service, plan or device is chosen without the owner (§4).

## 2. What exists already (not planned again)

- `metric_events` written by the core flows and the job `metric_events_sync` (B-34a); the OMTM card and the Channels block on Metrics from the events, without spend (B-34b).
- Lead sources and campaign codes parsed from the wa.me text, e.g. `(IG03)` (B-13); leads carry `source`, `channel`, `campaign_code`.
- Sprints, objectives, key results bound to metrics, check-ins and the page «Первые шаги» (B-28, B-51b PR #196, B-51c PR #197, the last two waiting to merge).
- Reporting views `v_*` and `query_metrics` for Phase B data (B-41a/b); notification rules, outbox and Telegram (B-30…B-33); the morning digest (B-33).
- Working hours as the stored setting `company.workingHours`, used by follow-ups (B-18); Settings shows them read-only.
- Not there yet: tables `campaigns`, `ad_spend_daily`, `web_traffic_daily`, `metric_definitions`, `metric_values`, `metric_alert_rules`, `metric_alerts`, `experiments`, `bot_conversations`, `bot_step_events`, `ai_visibility_prompts`, `ai_visibility_runs`, measurements, holidays, photo consent. The contractor panel, Marketing (S-16), the rest of Metrics and the report builder still read the demo set.

## 3. Tasks in order, by wave

Waves 1–3 are meant to be in `main` before the 60-day sprint starts on 10/01/2027: they let ads leads carry their campaign, give CAC per channel (KR S4.1, S4.2), the portfolio with consent (KR P1.2) and honest follow-up times, and a client's phone and data can be corrected or erased before the sprint's leads arrive.

| Wave | Task | Title | Delivers |
|---|---|---|---|
| 1 | C-01 | Campaigns and links | Table `campaigns` (channel, code such as `IG03`, name, city, contractor, active); Marketing → «Кампании»: owner and manager create and close a campaign; a ready wa.me link with the code in the prefilled text and a UTM link for a landing page; lead intake links the code to the campaign; `docs/UTM.md` (naming of codes and UTM parameters). No external service |
| 1 | C-02 | Working hours and holidays (gap of Phase B) | Settings → «Компания» → hours editable by the owner, with journal; holidays: national, Santa Catarina and the municipal ones of Blumenau and Balneário Camboriú for 2027, seeded from the official lists and editable (add, remove, «работаем в этот день»); follow-ups (B-18), case answer times (B-20b) and the first-reply time skip closed days. No external service (a static list, checked once a year) |
| 1 | C-03 🔍 | Photo consent and portfolio (gap of Phase B) | Per order, the client's answer about job photos: «нет» (default) / «да, без имени и адреса»; asked at Finish on the installer phone or set by owner and manager in the order, with date, who and how; «Портфолио»: after-photos of consenting orders only, download journalled as an export; the gate every later feature that picks a photo for marketing must call (social posts in D5). Counts KR P1.2 |
| 2 | C-04 🔍 | Ad spend by hand and from CSV | Table `ad_spend_daily` (campaign, day, spend in centavos, impressions, clicks, conversations); owner and manager type a day or import the CSV export of Meta Ads Manager or Google Ads (columns mapped once); journal; sync freshness «вручную, дата»; never a ledger row: the card charge stays a ledger expense, so the P&L does not count it twice |
| 2 | C-05 🔍 | OKR tables guarded in the database (gap of Phase B) | RLS on `sprints`, `objectives`, `key_results`, `checkins`: read by every staff role that opens Goals today (objectives stay shared, ADR 0011), write by `owner` and `system` only, matching the server rules of B-28 (check-ins: active owner) and B-51b; integration tests: manager, installer, contractor and accountant refused a write in the database itself; ADR 0011 amended (§5.3). Starts after PR #196 is in `main` |
| 2 | C-06 🔍 | Measurements: data and templates (C7) | Tables for measurement sets (order, job, job type, taken by, taken at) and measurements (field, label, value in mm, photo, note); templates per job type in Settings: curtains and blinds, TV mount, furniture assembly; RLS as jobs: an installer reads and writes own orders' sets only through the server service, as Start and Finish (ADR 0011) |
| 3 | C-07 🔍 | CAC per channel (phase gate) | View `v_channel_performance` (channel or campaign × period: spend, dialogs, leads, agreed, paid, revenue, CAC, ROAS; BACKEND §11.1); Metrics → «Каналы» and «Юнит-экономика» on real data: CAC per channel and blended, margin per order ÷ CAC (norm ≥ 3×), with counts and «мало данных» below `min_n`; metric keys for `query_metrics`. Gives the two figures of KR S4.2 |
| 3 | C-08 | Measurements on the phone (C7) | Job card: «У клиента» (the Start of B-21a, arrival time from the server clock), then «Произвести замеры»: the form for the order's job type, one field at a time; the REEKON tape types the value into the focused field in its Bluetooth keyboard mode and the form moves to the next field; unit, photo and note per field; cm and m become whole millimetres by one shared rule (half away from zero) on the screen and the server, and the field shows back the stored value, so a rounded value is never silent; saved to the order and the client. Works with typed values too. ⏸ only the test with a real tape |
| 3 | C-09 🔍 | Instagram bot webhook on a mock (C3) | `POST /api/webhooks/manychat` with the shared secret header (`MANYCHAT_WEBHOOK_SECRET`), idempotent by contact + event + step; `bot_conversations`, `bot_step_events`, `metric_events` (`dialog_started`, `lead_qualified`); a lead «Instagram Direct · bot» on `wa_clicked` or `human_requested`; Telegram alert on `human_requested` (urgent in working hours); recorded payloads as fixtures (BACKEND §21) |
| 3 | C-29 🔍 | Change a client's phone (gap of Phase B) | «Изменить» next to the phone in the client panel, owner and manager: the lead form's phone rules, a number of another client refused by name, two people at once, journal with the last four digits only; every later chat opens on the new number, including a quote sent again and the review request. No migration |
| 3 | C-30 🔍 | Erase a client on request (LGPD; gap of Phase B) | «Удалить по запросу» really erases, with a journal entry; the owner only, in the database too (a guard on `clients.deleted_at`: row-level security lets a manager set it today). Covers the client's own fields, quote texts (`quotes.client_message`) and quote PDFs in the storage, free text of leads, orders and cases, measurements with notes and photos (C-06), the Instagram bot's conversations (C-09) and the message queue (emptied by C-27's trigger); a phone changed before (C-29) must not survive anywhere but as the four digits the journal keeps. The figures the books need stay. Starts after C-06, C-09 and C-27 are in `main` |
| 4 | C-10 | Measurements in the order and client history (C7) | Order drawer and client card show every set with photos; owner and manager correct a value with a reason (journal); the client's LGPD export includes them: place, values, notes and photos |
| 4 | C-11 | Metric registry | Table `metric_definitions` with the set of §20.2 (key, RU/PT name, view, unit, good direction, AARRR stage, leading flag, target, `min_n`); «Как считается» on every number of Metrics |
| 4 | C-12 | Marketing screen on real data (S-16) | City card, events list with one action each, tabs «Каналы» and «Кампании» from C-01, C-04, C-07; campaign drill-down; site card shows «нет сайта» until GA4 (C-24) |
| 5 | C-13 | Nightly metric values | `metric_values` (day × city × channel), job `metrics_refresh` every 15 min for today and `metrics_snapshot` nightly; data-source freshness strip on Metrics (stale > 26 h = warning) |
| 5 | C-14 | Bot funnel | View `v_bot_funnel`, Channels row «Instagram bot», completion per step, WhatsApp click rate; suggested link of a WhatsApp lead with `(IGDM)` to its bot conversation (name + time), confirmed by a person; the linked pair counts once in the funnel and gets its board card, the conversation joins the client's LGPD export and erasure, and conversations that never became clients get a time limit (left by C-09, BACKEND §21) |
| 5 | C-15 🔍 | Contractor panel on real data (C6) | S-25 from C-01, C-04, C-07: an ads contractor sees own campaigns only, aggregated, no client names or phones; RLS on `campaigns` and `ad_spend_daily` for the contractor (invariant 6); «Скачать отчёт» journalled; the content part waits for Social (D5) |
| 6 | C-16 | Funnel and leading indicators on real data | Metrics main tab: funnel bars with stage conversion and «biggest loss», leading tiles: first reply median inside working hours (C-02), quote sent within 1 h, installer load next week, punctuality |
| 6 | C-17 | Alert rules on the server | `metric_alert_rules`, `metric_alerts`; the default rules of §20.4; evaluation job; open → acknowledged → resolved; one alert per rule per day; urgent to Telegram at once, the rest by the notification rules (B-32) |
| 6 | C-18 🔍 | Report builder on real data (S-22, C6) | Reports P&L, orders, channels, contractors, installers for a period and city; CSV and printable PDF; owner and accountant; every export journalled |
| 7 | C-19 | Alerts tab | Metrics → «Тревоги и пороги»: open alerts with Открыть / Обсудить (Phase E) / Создать эксперимент, rules edited by the owner with journal |
| 7 | C-20 | Meta Ads adapter, mock first (C1) | Daily spend, impressions, clicks and conversations per mapped campaign into `ad_spend_daily`, replacing manual rows for those campaigns; freshness per source. ⏸ live: §4.2 |
| 7 | C-21 🔍 | AI visibility, manual part (C5), in two PRs: C-21a data and server, C-21b screens | `ai_visibility_prompts` (the 14 prompts, editable in Settings → Marketing), `ai_visibility_runs` with a manual phone check and a screenshot, readiness checklist (Google Business Profile verified, site, reviews vs KR S3.1, Bing Places, Apple Business Connect, same name, phone and hours), card on Metrics. Free |
| 8 | C-22 | Experiments (§20.6) | `experiments`: hypothesis, metric, guardrail, baseline, target, dates, status, decision, learning; tab «Эксперименты»; «Создать эксперимент» from an alert; Friday review lists the running ones |
| 8 | C-23 | Google Ads adapter, mock first (C1) | Same as C-20 for Google Ads. ⏸ live: §4.2 |
| 8 | C-24 | GA4 adapter, mock first (C2) | Daily sessions and WhatsApp clicks into `web_traffic_daily`, view `v_web_traffic_daily`, site card on Marketing; channel group «AI assistants» (BACKEND §22.2). ⏸ live: needs a website (§4.4) |
| 9 | C-25 | AI assistants check, mock first (C5) | Adapters for the engines of BACKEND §22.1 behind `ai_connections`, job `ai_visibility_check` Monday 06:00, hard cost cap per run (default US$ 3), parsing «mentioned» and position, alerts of §22.2. ⏸ live: paid keys (§4.5) |
| 9 | C-26 | Anomalies | Statistical check of §20.5 (28-day baseline, robust z ≥ 3, material change, n ≥ `min_n`), at most 3 a day, the rest to the morning digest; the AI explanation of each comes in Phase E (E4) |
| 9 | C-27 | Mailing link from the client's current phone (gap of Phase B) | «Открыть чат» builds the wa.me link from the client's current phone; an erased client's queued messages lose their text and link (`phase-b.md` §7) |
| 10 | C-28 | Phase C acceptance | `docs/acceptance/phase-c.md`; gate of §6 |

30 tasks. Order inside a wave does not matter; a task starts as soon as its own dependencies are in `main`.

**Switch-on tasks** (⏸, one small PR or settings change each, done when the owner has the account; each repeats the adapter's contract tests against the real service once):

| Switch-on | Needs from the owner | Then |
|---|---|---|
| ManyChat live | ManyChat Pro (§4.1), the Instagram professional account connected to ManyChat, the bot flows in PT-BR | After C-14: `MANYCHAT_WEBHOOK_SECRET` set, one test conversation reaches the panel, the UNVERIFIED points of BACKEND §21 checked |
| Meta Ads live | Meta Business account with the ad account, an app with Marketing API, a system-user token (§4.2) | Yesterday's spend matches Ads Manager |
| Google Ads live | Only if he runs Google Ads: Google Cloud project with Google Ads API access (§4.2) | Same check |
| GA4 live | A website with GA4 and a service account with read access (§4.4) | Yesterday's sessions match GA4 |
| AI assistants live | Paid API keys for the chosen engines (§4.5) | One weekly run under the cost cap |
| REEKON test | A REEKON tape (T1 or T1R), if he decides to buy one (§4.6) | A curtain measurement filled from the tape on an iPhone and an Android phone |

## 4. External services: account, cost, stub (checked 27/12/2026)

Nothing here is bought or opened by us: each line is the owner's decision. Prices change; re-check at the switch-on.

### 4.1 ManyChat (Instagram Direct bot, C-09, C-14)
- **Account:** the owner's ManyChat account with the company's Instagram professional account. Integrations and API access (the External Request the webhook needs, BACKEND §21) come with **Pro**.
- **Cost:** Pro from about **US$ 29 a month billed yearly** (higher billed monthly; the base allowance and the price per extra contact depend on the plan; check manychat.com/pricing).
- **Stub:** the webhook runs on recorded payloads; Instagram Direct messages are answered by hand and the lead is typed with source «Instagram Direct».
- **Note:** a webhook needs a public HTTPS address. Until the server (B-38b) it can only reach the Vercel test with its test database, not the real data.

### 4.2 Meta Marketing API and Google Ads API (ad spend, C-20, C-23)
- **Meta:** free. The owner's Meta Business account with the ad account, an app with the Marketing API, a system-user token in `.env` (`META_*`). For one's own ad account standard access to `ads_read` is enough and needs no App Review (Meta docs); it is rate-limited, fine for one daily sync.
- **Google Ads:** free. Access now goes through a Google Cloud project (developer tokens are being retired, Google Ads blog 09/2026); new Basic access needs brand verification. Only worth it if he runs Google Ads; the sprint's KR is Instagram Ads.
- **Stub:** manual spend and CSV import (C-04) from the first day, so CAC never waits for an API.

### 4.3 Meta / Google accounts without CNPJ
- An ad account, the Instagram professional account and the Google Business Profile can be opened by the owner as a person; whether each asks for a CNPJ is checked at its switch-on. The panel stores no tax data here.

### 4.4 GA4 (site visits, C-24)
- **Account:** free Google Analytics property + a Google Cloud service account with read access (`GA4_*`). The Data API is free within daily quotas.
- **Blocker:** there is **no website** yet (no domain). GA4 has nothing to measure until a site exists.
- **Stub:** the site card says «нет сайта»; attribution works through the campaign codes in the wa.me text (C-01).

### 4.5 AI assistants check (C-25)
- **Accounts and cost:** paid API keys per engine (OpenAI, Google Gemini, Perplexity, Anthropic), each with web search, billed per call; 14 prompts × the chosen engines once a week, with the hard cap of US$ 3 per run (BACKEND §22.1). Exact prices are checked at C-25.
- **Stub:** the manual phone check of C-21 (free) and the readiness checklist.

### 4.6 REEKON laser tape (C-08)
- **Device:** a REEKON T1 or T1R tape, bought by the owner if he wants it; no account, no subscription for the keyboard mode. Price and delivery to Brazil checked when he decides.
- **Stub:** values typed by hand into the same fields; the form is the same.

### 4.7 What waits for a domain, CNPJ or the Inter PJ account
- Nothing in Phase C needs CNPJ or Inter. Only GA4 needs a website (a domain or the approved subdomain). The ManyChat webhook on real data needs the server (B-38b).

## 5. Gaps from Phase B, and what changes

### 5.1 Working hours and holidays (C-02)
`company.workingHours` exists but cannot be edited, and no day is ever closed for a holiday, so a follow-up can fall on Natal. C-02 makes the hours editable, adds the holiday list and applies it wherever working hours count. Proposal for closed days: national holidays, Santa Catarina's, and the municipal holidays of Blumenau and Balneário Camboriú (the city of the order decides).

### 5.2 Consent for job photos on social media (C-03)
`phase-b.md` §7: the consent flag of BACKEND §10 becomes a gate. C-03 stores the answer per order and gives the one check every later feature calls before a photo leaves the panel (the portfolio download now; social posts in D5).

### 5.3 Database write policy for the OKR tables (C-05)
ADR 0011 says «`metric_events` and objectives stay without RLS (no personal rows; staff-only modules)». Today only the server stops a manager or contractor from changing a sprint or a check-in (B-28, B-51b); the reviewer of #196 advised a database rule too. Change in ADR 0011: «objectives stay without RLS» is replaced by «`sprints`, `objectives`, `key_results` and `checkins` have RLS: every staff role that may open Goals reads them; only `owner` and `system` write». `metric_events` stays without RLS.

## 6. Phase C exit gate (roadmap §2)

1. **CAC per channel is calculated automatically** from ad spend (manual, CSV or API) and the leads, agreed quotes and paid orders of each channel, with counts and «мало данных» below `min_n` (C-07).
2. Metrics shows the funnel, OMTM, channels, unit economics, alerts and experiments on real data; every number has «Как считается».
3. Contractor panel shows own campaigns only; an e2e test proves a contractor cannot read another contractor's campaign or any client name.
4. Each adapter (ManyChat, Meta, Google Ads, GA4, AI assistants) passes its contract tests on the mock; the ones the owner switched on also pass once against the real service.
5. Measurements: a measurement filled on the phone shows in the order and the client card.
6. `docs/acceptance/phase-c.md` signed by the owner.

## 7. Decisions for the owner (each with a recommendation)

Decided 27/12/2026: the owner accepted every recommendation below.

1. **Ad spend before an API.** Manual entry and CSV import from Ads Manager (free, ready for the sprint), or wait for the Meta API (needs his Business account, an app and a token). Recommendation: manual and CSV now (C-04), the API in wave 7 once he has the account.
2. **ManyChat Pro.** About US$ 29 a month billed yearly; the bot webhook needs it. Recommendation: build on the mock now and buy Pro only when the Instagram ads start and DMs come in faster than he can answer by hand.
3. **Website for GA4.** Recommendation: GA4 waits until there is a site (domain or the approved subdomain); the wa.me codes cover attribution meanwhile.
4. **Google Ads.** Recommendation: last, and only if he plans Google Ads; manual spend covers it until then.
5. **AI assistants check.** Recommendation: the free manual check and checklist first (C-21); paid keys after the Google Business Profile and the first reviews exist, with the US$ 3 cap.
6. **Photo consent answers.** Recommendation: two answers, «нет» by default and «да, без имени и адреса», asked at Finish; a name in a post only with a separate yes later (D5).
7. **Holidays.** Recommendation: national + Santa Catarina + the municipal ones of Blumenau and Balneário Camboriú, closed by default; he can mark a holiday as a working day.
8. **Who types ad spend.** Recommendation: owner and manager; the ads contractor only reads own campaigns.
9. **REEKON tape.** Recommendation: build C-08 with typed values; buy one tape for the test when he is sure about the device (price and delivery to Brazil checked then).
