# BACKEND — Casa Prumo management dashboard (binding spec for Claude Code)

> **How to use:** put this file at `docs/BACKEND.md`. It is a **binding input** for the Planner (`docs/PLANNER_DEV.md`) and for every coding session. The Planner turns it into `04_data_model.md`, `05_architecture.md` and tasks; any deviation needs a short decision record (`docs/adr/NNN-title.md`) with the reason.

---

## 1. Principles

- **One app, one database, one worker.** Next.js (TypeScript, strict) serves UI + API; a separate Node worker process runs background jobs (pg-boss on the same PostgreSQL). No microservices.
- **Service layer.** Every write goes through a service function: validate (Zod) → check permissions → write → write the **audit event in the same transaction** → enqueue side effects (jobs). UI and API never write to tables directly.
- **Money = integer centavos** (`amount_cents bigint`), currency BRL. No floats anywhere in money math. Percentages as basis points (`4500` = 45.00%).
- **Time:** store `timestamptz` in UTC; display and schedule in `America/Sao_Paulo`. Business dates (e.g. sprint day) computed in that zone.
- **IDs:** UUIDv7. Human order numbers separately: `#0142` (sequence).
- **Soft delete** (`deleted_at`) for business records; hard delete only for LGPD erasure, via a dedicated, logged procedure.
- **Configuration over code:** thresholds, prices, pay models, tax tables, schedules, quotas live in `settings` / config tables, versioned with `effective_from`.
- **Idempotency** for anything that moves money or sends messages (idempotency keys, unique provider ids).

---

## 2. Domain model (core tables)

Group | Tables (key fields)
---|---
People & access | `users` (name, email, phone_e164, role, contractor_work ads/content, position, status active/inactive, locale ru/pt-BR, totp_enabled, last_login_at) · `role_permissions` (role, module, can_view, can_edit, can_export) · `sessions` · `devices`
Geography | `cities` (code BLU/BC/…, name, launched bool, launched_at) · `stages` (name, cities, okr_set_id, launch_rule json)
Clients & sales | `clients` (name, phone_e164 unique, city_id, district, condo, address, access_status, source, campaign_code, channel B2C/B2B, partner_id, tags[], birth_date null, marketing_consent bool, consent_at, consent_source, notes) · `leads` (client_id, source, campaign_code, utm json, first_message_at, status) · `partners` (type designer/architect/curtain_shop/store/factory, contact, commission_bp, price_list_id, status)
Pricing & quotes | `services` (code, name_ru, name_pt, unit, base_price_cents, b2b_price_cents, est_minutes, consumables_est_cents) · `price_steps` (name Base/+20/+40/+60/B2B, multiplier_bp, active_from, active_to) · `quotes` (order_id, price_step_id, subtotal_cents, travel_fee_cents, total_cents, target_ok bool, sent_at, valid_until, response, refusal_reason, pdf_file_id, client_message, follow_up bool) · `quote_items` (quote_id, service_id, qty, unit_price_cents, modifiers json, note)
Orders & jobs | `orders` (number, client_id, city_id, status enum, scheduled_at, final_amount_cents, payment_method, nfse_status, review_status, margin_snapshot json) · `order_installers` (order_id, user_id, share_bp) · `jobs` (order_id, installer_id, started_at, finished_at, start_geo null, checklist json, photos_before int, photos_after int)
Payments | `pix_charges` (order_id, txid unique, amount_cents, expires_at, status, qr_payload, provider 'inter') · `payments` (order_id null, method, amount_cents, status, txid, e2e_id unique, paid_at, payer_name_masked, raw_ref) · `unmatched_payments` (payment_id, reason, resolved_by, resolved_at)
Finance | `ledger_entries` (type income/expense/investment, category, amount_cents, date, method, order_id null, attachment_id null) · `pay_models` (type fixed / fixed_plus_bonus / pct_of_job, params json, effective_from) · `payouts` (user_id, period, amount_cents, status due/paid, proof_file_id) · `tax_rules` (regime MEI/SIMPLES_III/…, effective_from, table json)
Operations | `inventory_items` (name, unit, min_qty, cost_cents) · `stock_movements` (item_id, qty, reason, job_id null, user_id) · `tool_assignments` (tool, serial, user_id, issued_at, returned_at)
Goals | `objectives` · `key_results` (objective_id, type number/pct/currency/bool, target, current, metric_binding) · `checkins` (kr_id, value, score, confidence, comment) · `tasks` (assignee_id, kr_id null, due_date, status, source manual/planner_draft)
Marketing | `campaigns` (channel meta/google_ads/…, code, name, active) · `ad_spend_daily` (campaign_id, date, spend_cents, clicks, impressions) · `web_traffic_daily` (date, sessions, whatsapp_clicks, source) · `social_accounts` · `social_posts` · `post_stats`
Metrics | `metric_definitions` (key, name_ru, name_pt, formula_view, unit, good_direction up/down, aarrr_stage, leading bool, target, min_n) · `metric_events` (ts, stage, channel, campaign_code, city_id, client_id, lead_id, order_id, value_cents, source) · `metric_values` (metric_key, date, city_id null, channel null, value, n) · `metric_alert_rules` (metric_key, filter json, operator, threshold, window_days, consecutive, severity, recipients) · `metric_alerts` (rule_id null, kind threshold/anomaly, metric_key, observed, baseline, explanation, status open/ack/resolved) · `experiments` (title, hypothesis, metric_key, guardrail_key, baseline, target, starts_on, ends_on, status, decision, learning) · `sprints.omtm_metric_key`
AI visibility | `ai_visibility_prompts` (text, lang, city_id, service, segment b2c/b2b, active) · `ai_visibility_runs` (week, engine, prompt_id, city_context, ran_at, mentioned bool, position null, competitors json, cited_urls json, excerpt ≤ 300 chars, tokens, cost_cents, error) · `clients.source` adds `ai_assistant` with `source_detail` (chatgpt, gemini, perplexity, copilot, siri, other) · campaign channel `chatgpt_ads`
Instagram bot | `bot_conversations` (manychat_contact_id unique, ig_username, first_name, city, district, service, photo_url, status, started_at, last_step, wa_clicked_at, human_requested_at, lead_id null) · `bot_step_events` (conversation_id, step, ts)
Messaging | `message_templates` (code, lang, body, variables) · `message_queue` (client_id, template_id, order_id, quote_id (the quote a message sends, B-17b), rendered_text, wa_link, status prepared/opened/sent_marked, campaign) · `follow_ups` (quote_id, kind retorno_24h/ultimo_72h, due_at, status) · `review_requests` (order_id, due_at, status, sent_at, review_received_at, rating)
Service | `cases` (order_id, type complaint/warranty, sla_due_at, status) · `reviews` (order_id null, platform google, rating, author_masked, received_at)
AI | `ai_conversations` (user_id, screen_context json) · `ai_messages` (conversation_id, role, text, tokens_in, tokens_out) · `ai_usage_daily` (user_id, date, model, questions, tokens_in, tokens_out, cost_cents, refused_by_filter) · `ai_drafts` (kind task/message/report, payload json, status pending/approved/rejected, approved_by)
Updates & health | `app_versions` (version, installed_at, installed_by, duration_s, result, rollback_of) · `update_checks` · `server_metrics` (ts, cpu_load1/5/15, mem_used/total, swap, disk_free/total, db_size, queue_backlog, http_p95_ms, error_rate) · `incidents`
Settings & delivery | `ai_connections` (name, type, base_url, api_key_enc, key_last4, model, headers_enc json, max_tokens, temperature, timeout_ms, price_in/out per 1M tokens, daily_cap_cents, status, last_test_at, last_latency_ms) · `ai_routes` (use_case, connection_id, fallback_connection_id) · `telegram_bot` (token_enc, token_last4, bot_username, webhook_secret, status) · `telegram_recipients` (user_id or group, chat_id, linked_at) · `notification_rules` (event_type, enabled, recipients, delivery instant/hourly/daily/weekly, time_local, weekday, urgent bool) · `notification_outbox` (event_type, payload, created_at, due_at, sent_at, status)
Platform | `audit_events` (section 8) · `files` (s3_key, mime, size, entity_type, entity_id, exif_stripped, kind: `before`/`after` for job photos, null otherwise) · `settings` (key, value json, version, effective_from) · `notifications` · `telegram_links` · `job_runs` (job, started_at, finished_at, status, error) · `backup_runs` (section 9)

---

## 3. Invariants (must be enforced in code and covered by tests)

1. Money math only in integer centavos; rounding rule documented once (half-up to the centavo).
2. An order can be **done & paid** only if confirmed payments ≥ `final_amount_cents`; otherwise `partially_paid`. Owner override is allowed and audited.
3. One **active** Pix charge per order; `txid` unique, `[a-zA-Z0-9]{26,35}`.
4. Pix webhooks are **idempotent by `e2e_id`**: a replay never creates a second payment.
5. Marketing messages only to clients with `marketing_consent = true`; service messages (quote, schedule, review request) allowed for active orders.
6. **Row-level access:** installers only see rows where they are the installer; contractors only their campaigns' aggregates. Enforced in the repository layer **and** Postgres RLS policies.
7. Every create/update/delete/send/approve/login/export writes an audit event in the **same transaction**.
8. The AI never writes business records directly: only `ai_drafts`, approved by a human.

---

## 4. Key flows

### 4.1 Lead intake
Manual entry or forwarded chat → parse campaign code from the prefilled wa.me text (e.g. `(IG03)`) → dedupe client by `phone_e164` → create lead with source/campaign → audit → Telegram "new lead".

### 4.2 Quote calculator (feature 1)
Pick services → apply active price step (B2C) or B2B price → modifiers (high ceiling +30%, porcelain +R$ 80/point, urgent +25%) → travel fee by city/day → **total vs target average ticket (default R$ 750, setting)**: below target → warning + upsell suggestions (services or combos from the price list that close the gap) → **internal margin preview** (4.5) visible to owner only → PDF in PT-BR (react-pdf, company data, validity 7 days) → wa.me link with prefilled PT-BR text + signed PDF link (valid 7 days) → `quotes.sent_at` → schedule follow-ups.
Modifier base (owner decision 07/12/2026): high ceiling and urgent are percentages of the items subtotal (they add up, they do not compound); porcelain is a flat amount per point; the travel fee is added last and is never scaled. Rounding: half away from zero to whole centavos (`src/lib/money.ts`).
Engine (B-15): `src/lib/quote-engine.ts` computes every quote (the server and the screen's preview share it); unit prices are rounded once per unit, then × quantity; each percentage modifier is rounded on its own; no discounts. B2B clients always get the B2B prices; the B2B step is never used for a B2C client. `src/server/quotes` prices from the database: services, the price step in force at the moment (a draft keeps its step after the step ends), settings `quote.rules` (target, modifiers, validity) and `quote.travel_by_city` (fee and cost per city slug), read as the row in force at that moment; a setting that does not parse, or a rules row with a field missing, stops the quote. A quote's items subtotal and total are capped at R$ 1.000.000. Drafts are saved with their journal entry in the same transaction; a sent quote never changes. Settings → Компания (B-06c, `src/server/settings/`) reads and writes the same two keys: an owner's save (server action behind `authorize("settings", "edit")`, then the person is checked again as an active owner) adds the next `version` of each changed key, in force from that moment, validated by the same schemas the engine reads with, under an advisory lock, with one `settings`/`update` journal entry listing every change; quotes priced earlier keep the values of their moment. The quote screen, its PDF and Metrics show the values in force; the demo keeps them on the device. A row dated in the future is not written by the screen; if one is added by hand it takes over at its date.
PDF (B-16): `src/server/quotes/pdf/` renders the PT-BR PDF with react-pdf from the **stored** quote (lines, subtotal, modifiers, travel fee, total exactly as the engine saved them; nothing is recomputed) and refuses a quote whose stored lines do not add up (`QUOTE_TOTALS_MISMATCH`) or that has no lines (`QUOTE_EMPTY`). Company facts come from the setting `company.legal` (trade name, legal name, CNPJ, phone, e-mail, city; demo values until the owner fills it in). Text is limited to the PDF's built-in WinAnsi font (other characters are replaced, never dropped silently). `issueQuotePdf` runs in `withAudit` with the quote row locked: it reuses the quote's current PDF or makes one, stores it in the S3 bucket (`quotes/<quoteId>/<fileId>.pdf`, `files.entity_type = quote`), sets `quotes.pdf_file_id` and writes an `export` journal entry (file, order, total, validity, made or reused) for every PDF taken. A draft's PDF is valid until the end of the São Paulo day of issue + `quote.rules` validityDays as in force at that moment (read back from `files.created_at`; `quotes.valid_until` stays for sent quotes); saving a changed draft drops its PDF; a draft PDF past its validity is made again; a sent quote's PDF is never made again (`PDF_FILE_MISSING` if its file is gone). Sending (B-17) sets `valid_until` from `draftPdfValidUntil`. Routes: `GET /api/quotes/<order number>/pdf` (edit rights on Orders in the role matrix, owner and manager by default; same-site only; headers `X-Quote-Client-Link`, `X-Quote-Valid-Until`) and the public client link `GET /q/<token>` (see §10).
Drafts from the screen (B-17a): with `CP_DATA_SOURCE=db` the quote screen saves its draft on the server (server action `saveQuoteDraftAction`, `authorize("orders", "edit")`, then `saveOrderQuoteDraftAudited` (`saveOrderQuoteDraft` in `withAudit`): order row locked, row scope set, the order's newest quote updated while unsent, a new draft after a sent quote; B2B clients are always saved at the B2B step). The screen sends only service codes, quantities, notes, modifiers, the price step, the client message and the follow-up switch; the server prices it with the engine, and the screen warns when the saved total differs from its preview. A save that changes nothing commits nothing (no journal entry, the PDF is kept). `quotes.client_message` keeps the PT-BR message as the owner edited it (null = text made from the items) and `quotes.follow_up` whether to plan follow-ups (B-18). **Only today's prices reach the client** (default proposed in B-17a, owner decision pending): before a draft's PDF is made (and before sending, B-17b) `assertDraftCurrent` prices the draft again at that moment with its own step; if the step (its row) has ended, the client moved between B2C and B2B, a service is no longer offered, or the lines, modifiers, travel fee or total differ, it refuses with `QUOTE_OUTDATED` (409, details `reason` = `price_step_ended` | `channel_changed` | `service_not_offered` | `prices_changed`, `totalCents`, `currentTotalCents`) and nothing is written; saving the draft again reprices it. The screen moves a B2C draft whose step has ended to the week's step and says so. A sent quote is never repriced.
Sending to WhatsApp (B-17b): the app sends nothing itself (no WhatsApp API, CLAUDE.md); it prepares the chat and the owner sends it in WhatsApp. Server action `sendQuoteAction(orderNumber, {quoteId, totalCents})` (`authorize("orders", "edit")`, needs the S3 storage; the screen passes the quote its save returned and the total it showed) calls `sendQuote` (`src/server/quotes/send.ts`) in one `withAudit` transaction. It locks the order, then the quote (the same order as a save, so a save and a send of one order wait for each other), and refuses with `QUOTE_CHANGED` (409) when the newest quote or its total is not the one the screen showed. Then: the edited message must still name the saved total (`QUOTE_MESSAGE_TOTAL`, 409, before any PDF is made), `assertDraftCurrent` (`QUOTE_OUTDATED`), the PDF made, or reused only if it was made today (São Paulo), so the client always gets the whole validity (`issuePdfFor(..., { madeToday: true })`, its `export` entry), `quotes.sent_at` = now and `valid_until` = the PDF's "Válido até", the order moves to `quote_sent` only if it is still `new_lead`, and the text and its `https://wa.me/<digits>?text=…` link go to `message_queue` (kind `service`, status `prepared`, `quote_id` set; `opened`/`sent_marked` come later). The text is the owner's edited message (`quotes.client_message`) or the PT-BR text made from the items, then a blank line and the client's PDF link (`/q/<token>`, valid until the same date). The journal entry is `send_prepared` on the quote (total, validity, file, message id, order status before/after; no text, no name, no phone). A repeat send writes nothing and returns the chat prepared the first time (`alreadySent`): saving the screen's draft unchanged after a send returns the sent quote (`changed: false`) instead of a new draft, as long as it is still valid; after its validity a repeat send is refused (`QUOTE_EXPIRED`, 409) and a save starts a new draft. The screen shows "quote of R$ … sent on …, valid until …" with a link back to the chat. Follow-ups (`quotes.follow_up`) are planned in B-18.

### 4.3 Follow-ups (feature 3)
On quote sent: create `follow_ups` at +24 h (`/retorno` text) and +72 h (`/ultimo` text), only inside working hours (Mon–Fri 08–18, Sat 08–12; setting). Cancelled automatically when a response is recorded. Due follow-ups appear in a "To follow up today" queue in Orders and in the morning digest; sending = one-tap wa.me.

### 4.4 Job, Pix payment and review request (feature 2)
Installer **Start** → `jobs.started_at` (+ optional geo) → **Finish** (min photos after: setting, default 2) → create Pix immediate charge at Banco Inter (`PUT /cob/{txid}`, txid derived from order id, idempotent) → QR on the phone → Inter **webhook** `/api/webhooks/inter/pix` (mTLS; validate payload; idempotent by `e2e_id`) → match by `txid` → payment confirmed → order paid → ledger income → installer payout accrual → audit → Telegram → **review request** queued for +2 h (setting) with the Google review link; also shown to the installer as a "Pedir avaliação" button on the paid screen.
- **Unmatched Pix** (no txid / unknown txid) → `unmatched_payments` inbox for manual matching.
- **Missed webhook** → `inter_pix_reconcile` job polls received Pix for the last 24 h every 15 min.
- **Implementation (B-22):** `src/server/payments/`. Services talk to the bank only through `PixProvider` (`createCharge` = `PUT /cob/{txid}`, idempotent by txid, the same txid with another amount is `TXID_CONFLICT`; `getCharge`; `getReceivedPix` = `GET /pix/{e2eid}`; `listReceivedPix` = `GET /pix` by window (≤ 7 days) and page, for reconcile; `parseWebhook`). A 2xx answer to a create is still checked against the amount asked, and an existing charge comes back in whatever state it is: after an expired or cancelled charge B-23 needs a new txid. `createPixProvider()` picks `InterPixAdapter` (OAuth client credentials with scopes `cob.write cob.read pix.read`, mTLS through Node's `https`, token cached until a minute before expiry, a 401 renews it once) when all of `INTER_CLIENT_ID`, `INTER_CLIENT_SECRET`, `INTER_CERT_PATH`, `INTER_KEY_PATH`, `INTER_PIX_KEY` are set, `InterMockAdapter` when all are empty, and refuses to start when only some are. Webhook check: the shared secret `INTER_WEBHOOK_SECRET` (32+ letters, digits, `-` or `_`, compared in constant time; empty refuses every delivery), and on the real adapter `clientCertVerified` from the proxy's mTLS check (B-24 passes it, B-25b sets up the proxy) is a path segment of the URL registered at the bank, because mTLS ends at the reverse proxy; the bank appends `/pix` to that URL, so B-24's route takes the secret from the path. Then the BCB body: a malformed entry refuses the whole delivery, amounts are read as text into centavos (never floats), a txid outside the charge format becomes null (unmatched inbox, "no txid"), a repeat of an EndToEndId inside one delivery is dropped, refunds (`devolucoes`) are reported with the original EndToEndId and kept when a repeat carries them, and refunds above the amount paid refuse the delivery. `PixError.toBody()` leaves out the details of 5xx errors (paths, the bank's answer); they are for the log. B-24 confirms each entry with `getReceivedPix` before booking it, so a forged delivery cannot mark an order paid, and dedupes across deliveries by `e2e_id` (invariant 4). The mock's QR payload (`MOCK.PIX/...`) is not a BR Code, so nothing it makes can be paid; payments happen only through `simulatePayment` in local runs and tests; its default store is per process, so B-24's mocked end-to-end flow needs a store shared by app and worker. Fixtures in `src/server/payments/fixtures/` (invented data, written from the BCB specification; compare with a real R$ 1 Pix at B-25b), fake bank for tests in `testing.ts`.
- **Partial payment** → `partially_paid`, reminder to owner.
- **Implementation (B-21a):** `src/server/installer/`. The phone app calls one server action, `jobAction(jobId, command)` (`src/features/installer/actions.ts`, `authorize({ installerApp: true })`, input checked with zod), with `start`, `check` (one checklist item) or `finish`; photos come through the upload route (Implementation (B-21b) in §10), which raises `photos_before` / `photos_after`. `runJobCommand` checks the acting person is an active installer (or the owner), then works as the server (`systemScope`, ADR 0011): it locks the job and its order (`FOR UPDATE`), refuses another person's job as `JOB_NOT_FOUND` (same answer as a job that does not exist), and takes every time from the server clock. Start is refused before the job's day (`NOT_DUE_YET`, São Paulo date) and while another job of the same installer runs (`OTHER_JOB_RUNNING`); Finish is refused until the checklist is complete (`CHECKLIST_INCOMPLETE`) and the after-photos reach the setting `jobs.rules` → `minPhotosAfter` (default 2, 0–20, read as the row in force; a row that does not parse stops the step; the owner sets it in Settings → Компания → «Выезды монтажника», saved as the next `jobs.rules` version with the company settings' journal entry). A repeated start, check or finish returns the job as it is (`repeated: true`) and writes nothing, so a double tap or a retry after a lost answer is safe. Each step writes its journal entry (`job_start`, `update`, `photo_recorded`, `job_finish`) in the same transaction, channel `phone`. Finish never writes money: when it is the order's last unfinished job and the order is `job_scheduled`, it moves the order by the confirmed payments already on it (invariant 2, checked again by the `order_payment_state_check` trigger): none → `awaiting_payment`; some → `partially_paid`; enough → `paid` (`paid_at` = the last payment's time), and returns `billing { orderId, orderNumber, amountCents (still due), totalCents }`, or `billing: null` when nothing is due or other jobs of the order are still open. An order with no `final_amount_cents` cannot be finished (`AMOUNT_MISSING`). **B-23 hooks here:** the same Finish step creates the Pix charge for the amount still due (see Implementation (B-23)); there is no second path that bills an order. **B-24 note:** an order paid in full by advances turns `paid` at Finish with no webhook, so the "order paid" steps (payout accrual, review request, margin snapshot) must also run for that case. **Status writers:** no other code may move an order back into `job_scheduled` from `awaiting_payment`, `partially_paid` or `paid`, or a later visit could bill it again. The phone shows the amount still due (final amount minus confirmed payments). Start takes a per-installer advisory lock, so two phones cannot start two jobs at once. `runJobCommand` must run as the top-level transaction: its `system` scope lasts to the end of the transaction. The phone app (`/m`) reads its day with `loadInstallerDay` under the installer's own row scope: today's jobs and any job still running, the next 7 days, the month's figures from finished jobs, the next payout; the stock tab, the assistant chat and «Pedir avaliação» stay on the demo set until their tasks (B-26 for reviews).
- **Implementation (B-23):** `src/server/payments/charges.ts` (`ensureOrderCharge`), called only by `runJobCommand`'s `finish`. Finish stays one transaction (job finished, order moved, journal); when the job ends `awaitingPayment` the same server call opens a second transaction that locks the job and its order again (`FOR UPDATE`), reads the amount still due from the database (`final_amount_cents` less confirmed payments, never from the phone), and calls `PixProvider.createCharge` inside it, so a bank error never undoes the finished work and only this order waits on the bank. txid = the order id without dashes + a 3-digit attempt (`001`–`999`, 35 characters, invariant 3); the next attempt follows the highest one stored for the order and never reuses a stored txid, and is made only after the active one expired or was cancelled, so the bank's idempotent `PUT /cob/{txid}` answers a retry with the same charge; a txid the bank already holds for another amount, in another state or with 2 minutes or less left (`TXID_CONFLICT`, e.g. left by a rolled-back transaction) is skipped, up to 5 in one call. A repeated Finish is the retry and the "new QR" button: an active charge for the right amount with more than 2 minutes left is shown again and nothing is written; otherwise the bank is asked (`getCharge`): paid there → the phone shows "confirming" (B-24 books it), expired or cancelled → our row is closed (`expired`/`cancelled`, journal `update`) and the next attempt is created; unknown to the bank → the same on the mock (it forgets on a restart) or once the charge has run out, but refused (`CHARGE_UNKNOWN`, shown as `FAILED`) on the real bank while it has not, so no second payable QR stands next to a live one; still active for another amount → `CHARGE_STALE` (an advance was recorded after the QR; the provider has no cancel yet, B-24/B-27 close it). Every new charge writes the journal entry `create` (section finance, entity `pix_charge`, with txid, amount, expiry, provider and attempt, never the QR payload) in the same transaction (invariant 7); a call that writes nothing rolls back. Expiry is the setting `pix.rules` → `chargeExpiresMinutes` (default 60, 5 min–7 days, the row in force). Bank or setup errors come back to the phone as `pix.state = "error"` (`PIX_UNAVAILABLE` for the provider's network or 5xx errors, `CHARGE_STALE`, `FAILED`) with the job still finished; only the error name and code are logged. The phone shows the QR (`uqr`), the amount, "valid until" and Copy for the copy-and-paste code. When the mock adapter is active (all `INTER_*` empty) the header and the QR panel show the "Pix: test mode" badge and the QR says it cannot be paid. Installers read charges only of their own orders (RLS, B-11). Open for B-24: an order fully paid by advances gets no charge and turns `paid` at Finish (see the B-24 note above).


### 4.5 Margin per order (feature 4)
`margin = revenue − installer pay (pay model) − consumables (stock movements, else service estimate) − travel cost (per-city setting) − ad cost (CAC of the lead's channel for that month) − tax estimate (regime table)`. Shown live in the quote (estimate), snapshotted on order close (`margin_snapshot`), recomputed nightly for open periods. Reports: margin by service, city, channel, price step, installer.
Engine (B-19a): `src/lib/margin-engine.ts` computes every margin (the quote screen's live estimate and the server share it): integer centavos, shares in bp, each component rounded once half away from zero, share × share in BigInt; revenue capped at R$ 1.000.000 like a quote; installer shares of an order above 10000 bp are refused. Installer pay, for each person on `order_installers` with the `pay_models` row in force on the São Paulo day: `pct_of_job` = revenue × `share_bp` × the person's `share_bp` on the order; `fixed_plus_bonus` = the per-order bonus × the order share, counted as earned (the margin is never shown higher than it may be); `fixed` = nothing per order (a monthly salary is overhead); no pay model, or no installer yet = revenue × `margin.rules` → `defaultInstallerShareBp`. Consumables: the order's jobs' `job_use` and `return` movements × `inventory_items.cost_cents` (more returned than used counts as 0) once any is recorded, else Σ qty × `services.consumables_est_cents` of the quote. Travel cost: `quote.travel_by_city` → `costCents` of the order's city. Ad cost: unknown (`null`, counted as R$ 0, marked `adCost: "none"` and shown as such) until ad spend is tracked (Phase C, C1). Tax: revenue × `margin.rules` → `taxBp`, an estimate until `tax_rules` (Phase D). The setting `margin.rules` = `{ defaultInstallerShareBp, taxBp }` (defaults 4000 and 150, the Phase A values), versioned like `quote.rules`; a row that does not parse stops the margin (`SETTINGS_INVALID`). `src/server/margin/`: `loadOrderMarginContext(db, orderId, at)` (everything but the revenue and the estimate, which follow the quote being edited) and `orderMargin(db, orderId, at)` (revenue = `final_amount_cents`, else the newest sent quote's total, else the newest draft's; null when there is none). **Owner only:** the quote page's data (`QuoteSource.margin`) carries the context only when the page asks for it (`quotes.load(id, { margin: true })`, the quote screen alone; never the client PDF preview `/print/quote/<id>`) and the reader is the owner (`scope.role === "owner"`); every other reader, and the system, gets `null`, so no other role's page holds pay models or the margin. `loadOrderMarginContext` and `orderMargin` themselves refuse any row scope but `owner` and `system` (`NOT_ALLOWED`): row security hides pay models from a manager, so a margin read as the manager would otherwise fall back to the default share quietly. A city with no `quote.travel_by_city` entry counts R$ 0 travel cost, like its travel fee. Not in B-19a: the snapshot on order close and the nightly recompute (B-19b), and the margin reports (with the agent views, B-41b).

### 4.6 Morning digest (feature 5)
07:00 daily, template-based (no LLM needed): today's jobs by installer and city, yesterday's revenue and payments, quotes awaiting answer, follow-ups due, open cases, risks (KR behind, payment late, backup failed). Sent to the owner's Telegram; optional 2-line AI comment if enabled.

### 4.7 Agents
Planner weekly plan (Mon 07:30) and review (Fri 16:00), on-demand reports, chat. Worker hourly watch rules. Tools read only through reporting views (`v_*`, section 11.1) and the `query_metrics` layer; outputs as `ai_drafts`. Per-role quotas and the installer pre-filter as in `PLANNER_DEV.md` 5.12.

### 4.8 Accountant package
Day 3 of each month: build PDF + CSV (revenue with NFS-e numbers, expenses with receipts, payouts) → draft → owner approves → email via SMTP → audit.

### 4.9 Opening cash
The cash balance is the setting `finance.opening_cash` (`{ cents, on }`, whole centavos, the start of a São Paulo day) plus every ledger entry from that day on (income +, expense and investment −). Service `src/server/finance/opening-cash.ts` (B-06d): only the active owner writes it (route gate on Finance edit, then the person re-checked in `users`); it is **set once**, and any later change is a **correction** that needs a reason (5–300 characters) and the owner's confirmation on a review step, and is refused when it changes nothing. The review step's «Было» is sent back with the correction and must still be the value in force, or the save is refused as `STALE` (a change saved meanwhile on another device is never overwritten unseen); saves of the key are serialised by an advisory lock. The amount is parsed again on the server from the form's text (no floats; |amount| ≤ R$ 10 000 000; zero and an overdraft allowed); the day is a real date from 01/01/2020 to today. Each save adds the next `version` in force from that moment (earlier values stay readable) and writes one journal entry in the same transaction (`finance`, `create` or `update`, before, after and reason). Without the setting the balance starts at zero on the ledger's first day and the screen says so; a stored value that does not parse stops the page rather than show a wrong balance. Any other place that shows the cash balance (the top bar, the agent views of B-41b) must count it the same way: the setting in force plus the ledger from its day.

---

## 5. Background jobs (pg-boss, timezone America/Sao_Paulo)

Job | Schedule | Notes
---|---|---
`inter_pix_reconcile` | every 15 min | Poll received Pix (last 24 h), match missed webhooks
`followup_dispatch` | every 10 min, working hours | Move due follow-ups to the queue
`review_request_dispatch` | every 15 min | Queue review requests due
`morning_digest` | 07:00 daily | Telegram to owner
`planner_weekly_plan` / `planner_weekly_review` | Mon 07:30 / Fri 16:00 | Drafts for approval
`worker_watch` | hourly | Watch rules, reminders
`ads_spend_sync` | 06:00 daily | Meta Ads + Google Ads spend, clicks
`ga4_sync` | 06:15 daily | Sessions, WhatsApp clicks
`social_stats_sync` | every 6 h | Post stats
`margin_recalc` | 02:30 daily | Recompute open-period margins
`audit_daily_export` | 00:10 daily | Yesterday's journal file (section 8.3)
`audit_chain_check` | 00:20 daily | Verify the journal hash chain (section 8.1); alert the owner on a break
`backup_nightly` | 03:00 daily | Section 9
`backup_wal_check` | every 5 min | WAL archiving works and nothing waits longer than 10 min; alert on change (section 9)
`backup_overdue_check` | 04:00 daily | No successful base backup today → Telegram to the owner (section 9)
`backup_offsite` | every 5 min | Encrypt new base backup and WAL files with age and copy them to the offsite bucket; alert on change (section 9)
`backup_files` | 03:20 daily | Encrypt new files of the storage (photos, PDFs) with age and copy them to the offsite bucket; alert on failure (section 9)
`backup_verify` | 03:40 daily | Newest base backup: finished < 26 h ago, checksum unchanged, size ≥ half of the one before, every file and WAL it needs offsite; alert on failure (section 9)
`backup_retention` | 03:52 daily | After a passed `backup_verify` the same day: delete base backups beyond 7 daily / 4 weekly / 12 monthly and the WAL no kept backup needs, locally then offsite; alert on failure (section 9)
`restore_test` | 1st Sunday 04:00 | Restore into scratch DB, compare row counts
`inter_cert_expiry_check` | 08:00 daily | Alert 30 days before expiry
`ai_usage_rollup` | 23:55 daily | Tokens and cost per user/model
`metrics_refresh` | every 15 min | Refresh metric views for today (section 20)
`metrics_snapshot` | 02:45 daily | Yesterday's `metric_values` per city and channel
`metrics_alert_scan` | every 15 min | Threshold rules (section 20.4)
`anomaly_scan` | 06:40 daily | Deviation from normal after the 06:00 syncs; AI explanation (section 20.5)
`ai_visibility_check` | Mon 06:00 | Ask every active prompt on every enabled engine; parse mentions (section 22)
`bot_stale_check` | hourly | Bot conversations stuck > 1 h get one reminder inside the messaging window (section 21)
`notification_dispatch` | every minute | Rules, quiet hours, digests, Telegram queue (section 16.3)
`update_check` | 04:30 daily (optional) | Check GitHub Releases, notify (section 18)
`server_metrics_collect` | every minute | Host agent metrics, alert rules (section 19)

Rules: every job is idempotent, retries 3× with exponential backoff, writes a `job_runs` row and an audit event; a final failure sends a Telegram alert to the owner.

---

## 6. API conventions

- Route handlers under `/api/v1/...` (and server actions for forms) — both call the same services.
- Zod schemas for input and output; OpenAPI generated from them.
- Errors: `{ "error": { "code": "QUOTE_NOT_FOUND", "message": "...", "details": {} } }` with proper HTTP status.
- Cursor pagination; filters as query params; ISO dates.
- `Idempotency-Key` header required on POSTs that create payments, charges or messages.
- Webhooks under `/api/webhooks/{provider}`; verify mTLS/signature; respond fast, process in a job.
- Rate limits: login 5/min/IP; AI chat by role quota; public endpoints none except webhooks.

---

## 7. Authentication and authorization

Better Auth or Auth.js; httpOnly secure cookies; argon2id; TOTP 2FA (authenticator app, e.g. Google Authenticator) mandatory for every user, owner, staff and contractors alike (owner decision 13/12/2026); session timeout 12 h idle, 30 days max; device list with remote sign-out. RBAC matrix from `role_permissions` + row-level rules (invariant 6). Deactivated users lose access immediately; their history stays.

Implemented (B-08, `docs/adr/0008-auth.md`): Better Auth called only from server actions through `src/server/auth/service.ts` (no `/api/auth/*` route, no sign-up); argon2id (m = 19 MiB, t = 2, p = 1), passwords 10–128 characters; session row with a sliding 12 h deadline, 30 days at most, cookie `cp.session_token` (httpOnly, SameSite=Lax, Secure on HTTPS), no cookie cache so sign-out and deactivation act at once; only `active` users get a session; rate limit 5/min per client address on sign-in and on password reset (`auth_rate_limits`); reset link valid 1 h, single use, token hashed in `auth_verifications`, ends every session of the person; journal entries `login`, `login_failed`, `logout`, `password_reset_requested`, `password_reset`, `password_set`. Without `APP_DATABASE_URL` and `BETTER_AUTH_SECRET` the panel stays the clickable demo. TOTP: B-09.

Implemented (B-09a, `docs/adr/0012-two-factor.md`): every sign-in needs the 6-digit TOTP code (RFC 6238, own implementation in `src/server/auth/totp.ts`). The password step leaves a half-open session (`auth_sessions.two_factor_at` empty) that `getCurrentSession` refuses; the code completes it and journals `login`; 10 minutes and 5 wrong codes per half-open session. First sign-in: enrolment with a QR code (drawn in the browser by `uqr`), the 32-character key and an `otpauth://` link, the secret bound to that session, confirmed by the first right code (`two_factor_enabled`), then 10 single-use backup codes shown once. Secrets encrypted with `SECRETS_MASTER_KEY` (now required for the real sign-in), backup codes stored as HMAC; a code works once (`auth_two_factor.last_step`); 10 wrong passwords per typed e-mail (hashed, unknown addresses too) or 10 wrong codes per person in 15 minutes stop tries for the window (`ACCOUNT_RATE_LIMITED`); a sign-in racing a password reset is refused (`PASSWORD_CHANGED`; the sign-in reads the password stamp under a share lock, so a change or reset still in progress is waited for). `resetTwoFactor` (owner) and `npm run auth:reset-2fa` (server console, the owner's own lost phone, `docs/RUNBOOK_2FA.md`) clear 2FA, sign out everywhere and journal `two_factor_reset`. The owner's reset button and staff devices in Settings → Users: B-12.

Implemented (B-09b-1, `docs/adr/0012-two-factor.md`): every signed-in person (any role) has «Безопасность» (`/account`; installers `/m/seguranca`): their completed sessions (browser and system from the user agent, client address, first and last activity, the current one first), «Выйти» on one other session and «Выйти на всех других устройствах» (journal `session_ended` with the count; the current session cannot be ended there), and the password change with full re-authentication (OWASP ASVS 5.0 V7.5.1): the current password checked with argon2 and a code from the authenticator app or an unused backup code; 10 wrong current passwords per person in 15 minutes stop tries (`password-user:<id>`), wrong codes count in the same per-person window as on the sign-in screen (`2fa-user:<id>`), the first refusal and every wrong password or code journalled as `password_change_failed`; the new password 10–128 characters and different; in one transaction (the password row locked and re-read, so a reset in between wins) it uses up the code (a code works once), stores the new hash, voids open reset links, ends every other session including half-open ones and journals `password_changed`; the current browser stays signed in. New device: a random 32-byte device cookie `cp.device` (`__Host-` on HTTPS, httpOnly, Lax, 400 days; only its SHA-256 in `auth_devices`, one row per person and browser, rows unseen for 400 days are deleted; a shared browser keeps one value for everyone who signs in on it, and only a value the server issued is kept) is set when the code step completes; a sign-in from a browser without a known cookie, by a person who already has a device, journals `new_device` in the same transaction, shows «Новое устройство» on the code screen and, after the response, sends a Telegram message (RU or PT, name, role, São Paulo time, browser, address) to active owners with a linked chat (`notifyNewDevice`, never fails the sign-in; via the mock adapter until the bot token is set). The first device after enrolment is not reported.

Implemented (B-12a): Settings → «Пользователи и права» reads and changes the `users` table (owner only; `src/server/users/`, server actions in `src/features/settings/users-actions.ts`). The list shows the real 2FA state (a confirmed `auth_two_factor` row) and never any secret. Invite: name, e-mail (unique, case-insensitive), role (manager, installer, contractor with ads and/or content, accountant; never owner), position and language; the person is stored `invited` and gets a single-use link valid 7 days (32 random bytes, only the SHA-256 kept in `auth_verifications` with the prefix `cp-invite:`, so it can never be used as a reset link and back); the link goes in the URL fragment (`/invite#token=…`) and is shown once to the owner to copy, and is also mailed through `sendMail` (mail mock until `SMTP_*`). «Новая ссылка» voids the old link. `/invite` (public) sets the password (10–128 characters), turns the person `active`, voids the link and journals `invite_accepted`; 5 tries a minute per client address; the first sign-in then sets up Google Authenticator (B-09a). Deactivate: status `inactive`, every session ended at once (the gate refuses `inactive` anyway), invite and reset links voided; the owner cannot deactivate themselves or another owner. Reactivate: back to `active` if the person has a password, else `invited` with no link until «Новая ссылка». Journal (section settings): `user_invited`, `invite_renewed`, `user_deactivated`, `user_reactivated`. Next: the owner's «Сбросить 2FA» and staff devices (B-12b), role change and matrix edits (B-12c).

Implemented (B-10, `docs/adr/0010-server-permissions.md`): every page, layout, route handler and server action goes through `guardPage` or `authorize` (`src/server/access/`) before it reads data; a unit test fails any page or handler without one. The role and person come from the session (`getCurrentSession`), the matrix from `role_permissions` on every request (migration 0011 holds the defaults of PLANNER_DEV §4 with the A-28b manager rights); a missing row is no access; the owner always has every right and Settings is the owner's whatever the rows say. Signed out → `/login` (API: 401); not allowed → the person's home (API: 403). Public: `/login`, `/login/2fa`, `/reset`, `/reset/new`, `/invite` (B-12a), `/offline`, `/sw.js`, the manifest and icons. The phone app `/m` opens to installers and the owner. The demo role picker exists only in the demo, and the demo is refused with `CP_DATA_SOURCE=db` and on a production build unless asked for (`CP_AUTH_MODE=demo`, or the Vercel preview). Row-level rules (own jobs, own campaigns, margin) stay with B-11 and the services.

Implemented (B-11, `docs/adr/0011-row-level-security.md`): invariant 6 in two lines. Each repository read runs in a transaction that names the person (`setRowScope`: transaction-local `casaprumo.scope_role` and `casaprumo.scope_user`); `dbRepositories(db, scope)` refuses sections outside the role (installer: Jobs only; contractor: Goals and Social) and keeps own jobs, own tasks and a contractor's own posts. Migration 0013 turns on Postgres RLS for 24 tables with a read and a write policy each for `casaprumo_app` (writers are a subset of readers; the accountant only reads; an installer writes nothing directly, the phone's actions are server services); no scope or an unknown role sees nothing; the owner login (migrations, worker, seed) is not limited. Migration 0012 adds `users.contractor_work` (ads / content); Social needs `content`.

---

## 8. Activity journal and logs

Three layers, so the owner can always answer **who did what, where, when and how**.

### 8.1 Activity journal (`audit_events`, append-only)
Fields: `id`, `occurred_at` (UTC) + `local_time`, `actor_type` (user / system / job / webhook / agent), `actor_id`, `actor_role`, `section` (Goals, Orders, Jobs, Finance, Team, Marketing, Social, Partners, Mailing, Reports, Settings, Auth), `entity_type`, `entity_id`, `action` (create, update, delete, login, login_failed, export, send_prepared, approve, reject, payment_received, webhook_received, job_run, ai_answer, ai_draft, backup, restore_test…), `channel` (web, phone, api, webhook, schedule, agent), `summary_ru` (one readable sentence, e.g. "Iurii изменил сумму сметы Ana Ribeiro: R$ 1.080 → R$ 1.180"), `diff` (JSON before/after, sensitive fields masked), `request_id`, `ip`, `user_agent`, `result` (ok / error + code), `prev_hash`, `hash`.
- **Immutable:** the app DB role has INSERT/SELECT only on this table; no UPDATE/DELETE. Each row stores `hash = sha256(prev_hash + row)`; a nightly check verifies the chain and alerts on a break.
- **Masking:** phone and CPF/CNPJ partially hidden in `summary_ru` and `diff`; passwords, tokens, keys and full card/bank data are never logged.
- **UI:** Reports → Journal: filters (date, person, section, action, channel), search, row → diff view, export CSV.
- **Implementation (B-03):** `src/server/audit/`. Services write only through `withAudit(db, context, work)` (the change and its entries in one transaction; work that records no entry is refused), `recordAuditEvent` (an entry on its own: refused login, error, webhook, job run) and `auditedExport` (the file is returned only with its `export` entry). The service masks `summary_ru`, `entity_id` and `diff` (field names are matched by whole words, so `tokens_in` or `totpEnabled` stay; Pix keys, e-mail addresses (first letter and domain stay: `j•••@gmail.com`), tokens and passwords in links, JWTs and bare CPF/CNPJ with valid check digits are masked too) and computes the chain; `diff` must be a JSON object or array. Appends are serialised by a transaction-level advisory lock taken just before the insert (waits at most 5 s), need READ COMMITTED isolation, and `seq` gives the chain order. The request id is made by the server, never taken from the client, and only the last `X-Forwarded-For` entry (our proxy's) is trusted. The hash covers every stored field except `local_time` (derived) in a fixed canonical form (`hash.ts`, format `cp-audit-v1`). `runAuditChainCheck` is the nightly `audit_chain_check` job (§5, registered in the worker as `src/server/jobs/audit-chain-check.ts`); it journals its own result, and a break is logged at error level until the urgent Telegram alert arrives with B-32. The app connects as `APP_DB_USER` (member of `casaprumo_app`, created by `npm run db:migrate`); `DATABASE_URL` (table owner) is for migrations only, and `assertAppRole` refuses a superuser, the owner or any role that may change the journal, and a database whose append-only triggers are off. When `DATABASE_URL` comes from the environment (a server, CI), `db:migrate` takes `APP_DB_USER`/`APP_DB_PASSWORD` from the environment too, never from a local `.env`.

### 8.2 Application logs
Structured JSON (pino) with `request_id`, level, module, duration; to stdout → Docker → rotated daily files `/var/log/casa-prumo/app-YYYY-MM-DD.jsonl` (keep 14 days on the server). Errors also to an error tracker (Sentry or self-hosted GlitchTip). Same masking rules.

### 8.3 Daily journal file
`audit_daily_export` writes yesterday's events to `journal/YYYY/MM/YYYY-MM-DD.jsonl.gz` and a readable `YYYY-MM-DD.csv`; stored in object storage and included in backups. Retention: journal at least 5 years (fiscal and labour records — confirm with the accountant); app logs 14 days on server, 90 days offsite.

---

## 9. Backups and recovery

Goal: **lose at most ~5 minutes of data** (RPO) and be back on a new server within **~2 hours** (RTO).

- **Nightly full backup at 03:00** (America/Sao_Paulo) of PostgreSQL with `wal-g` (or pgBackRest) **plus continuous WAL archiving** every ≤ 5 min → point-in-time recovery. (A nightly dump alone can lose up to a day of work.)
- **Files** (photos, receipts, PDFs, journal files): object storage with versioning, nightly `rclone sync` to a second bucket.
- **Config:** `docker-compose.yml`, proxy config and migrations in git; secrets encrypted (sops/age), never in git in plain text.
- **3-2-1:** offsite copy at a **different provider than the VPS** (e.g. Backblaze B2 or Cloudflare R2), encrypted client-side (age); the decryption key is kept by the owner in a password manager, not only on the server.
- **Retention:** 7 daily, 4 weekly, 12 monthly.
- **Verification:** `backup_verify` checks checksum, size and offsite presence daily; `restore_test` restores monthly into a scratch database and compares row counts of key tables; results go to `backup_runs`, the journal and Telegram.
- **Alerts:** failure, or no successful backup by 04:00 → Telegram to the owner.
- **Extra layer:** weekly VPS provider snapshot.
- **UI:** Reports → "Backups" card: last backup time, status, size, WAL lag, last restore test, offsite location.
- **Runbook:** the Planner writes `docs/RUNBOOK_RESTORE.md` (new VPS → install → restore base + WAL to a timestamp → restore files → DNS switch → smoke test), and it is rehearsed once before go-live.

`backup_runs`: `id, kind (full/wal/offsite/files/verify/restore_test), started_at, finished_at, status, size_bytes, location, checksum, error`.

- **Implementation (B-36a, local part):** PostgreSQL runs in our image `docker/postgres/Dockerfile` (official `postgres:17-alpine` plus WAL-G v3.0.11 built from the checksummed source) with `archive_mode=on`, `archive_command='wal-g wal-push %p'` and `archive_timeout=300`, so a WAL segment leaves the database at least every 5 minutes. WAL-G writes to `WALG_FILE_PREFIX=/backups/pg` on the Docker volume `backup-data` (same machine: protects against a broken database or a wrong delete, not against losing the disk; offsite is B-36b). `src/server/backups/`: `runBaseBackup` (a `running` row, `wal-g backup-push` with `{day, runId, source}` attached, the new backup found by `runId`, then `ok` with compressed size, `local:pg/basebackups_005/<name>` and a SHA-256 over the sorted file checksums of the backup; a scheduled retry reuses today's backup instead of making a second one), `checkWalArchiving` (`pg_stat_archiver` plus the `.ready` files in `pg_wal/archive_status`; a `wal` row, journal entry and Telegram only when the state changes), `checkBackupOverdue` (any `ok` `full` run started since São Paulo midnight). Alerts go to every active owner's linked Telegram chat (B-30) in their language and are logged at error level; never thrown. The PC driver runs WAL-G with `docker compose exec`; the server driver comes with B-38a. `npm run backup` makes one by hand, `-- list` and `-- status` show backups and WAL health. Offsite copy, encryption with age, retention and `backup_verify` are B-36b; restore and `restore_test` are B-37. Decisions in `docs/adr/0009-backups-local.md`.
- **Implementation (B-36b part 1, offsite copy):** `backup_offsite` (every 5 min) lists `/backups/pg`, encrypts each file not yet offsite with `age -r $BACKUP_AGE_RECIPIENT` inside the database container (age v1.3.2 built into the image) and streams it to the S3-compatible bucket of `BACKUP_S3_ENDPOINT`/`BUCKET`/`ACCESS_KEY_ID`/`SECRET_ACCESS_KEY` (optional `BACKUP_S3_REGION`) as `pg/<database system identifier>/<path>.age`: WAL first, a base backup's sentinel last, temporary files and unfinished backups skipped, nothing deleted or overwritten (a file of another size offsite is an error). `backup_runs` kind `offsite`: a row when the state changes and one per base backup complete offsite; Telegram to the owners once on failure and once on recovery. All variables empty: off, nothing written, one warning per worker start; some set: refused. `npm run backup -- offsite` copies now, `-- offsite-restore --key <file> [--to <folder>] [--database <id>]` decrypts the copy into `/backups/offsite-restore` (key via stdin into `/dev/shm`, removed after) and checks each base backup's checksum against its `full` row. `backup_verify` and retention 7/4/12 (the only step that deletes offsite) are part 2, the file storage copy part 3 (below). Decisions in `docs/adr/0013-backups-offsite.md`.
- **Implementation (B-36b part 2a, daily check):** `runBackupVerify` (`src/server/backups/verify.ts`), job `backup_verify` at 03:40 (no retries), `npm run backup -- verify`. Checks the newest base backup WAL-G lists: `fresh` (finished less than 26 h ago), `checksum` (recomputed now and equal to the one its `full` row recorded), `size` (not empty, at least half of the backup before), `offsite` (with the copy on: its folder, its sentinel and its WAL files from its name's segment to the one holding `finish_lsn` are in the bucket with their encrypted size, and no WAL file of that range is missing from the local archive; skipped while off, but failed when off after an earlier successful `offsite` row, since that means the `BACKUP_*` variables were lost). One `backup_runs` row kind `verify` per run (status, the backup's location and checksum, failed checks in `error`), a journal entry, and a Telegram message to the owners on any failed check or when the check cannot run. Retention 7/4/12 (part 2b) deletes only after a successful check.
- **Implementation (B-36b part 2b, retention):** `runBackupRetention` (`src/server/backups/retention.ts`, plan in `retention-plan.ts`), job `backup_retention` at 03:52 (no retries; between two runs of the 5-minute copy), `npm run backup -- retention [--dry-run]`. Runs only when the newest `verify` row started today (São Paulo) with status `ok`, and always keeps the backup it passed; otherwise it deletes nothing and writes a journal entry. Kept: the newest base backup of each of the 7 most recent São Paulo days that have one, of the 4 most recent ISO weeks and of the 12 most recent months, plus backups whose time is unknown (also a sentinel in the store that WAL-G does not list: kept with its WAL). WAL kept: everything from the first WAL file of the oldest daily backup kept (point-in-time recovery over 7 days), and for each older kept backup its own files up to the one holding `finish_lsn` (without it, up to the next backup's first file); with more than one timeline no WAL is deleted. Never deleted: `.history` files, WAL-G temporary files, unfinished backups, anything not recognised; delta backups stop the run. Order: locally first (a backup's sentinel, then its files and folder, then WAL), then offsite the same plan over the bucket's own backups (times from WAL-G, else from the `full` rows), never deleting an object whose file is still in the local store (the copy would send it again). One journal entry when something was deleted; a failure alerts the owners (`retention_failed`) and is journalled (`BACKUP_RETENTION_FAILED`). The application key needs delete rights on the bucket; on Backblaze B2 a delete only hides a file, so the bucket's lifecycle rule must remove hidden versions (README, ADR 0013 decision 15).
- **Implementation (B-36b part 3, file storage copy):** `runFilesCopy` (`src/server/backups/files-offsite.ts`), job `backup_files` at 03:20 (no retries), `npm run backup -- files`. Lists the app's bucket (`S3_*`), and every object not yet offsite is read, piped through `age -r $BACKUP_AGE_RECIPIENT` in the database container and uploaded to the `BACKUP_S3_*` bucket as `files/<S3_BUCKET>/<key>.age`; nothing is deleted or overwritten offsite (an object of another size there is an error), and retention never touches `files/`. Instead of `rclone sync`: the same age key and S3 client as the database copy (ADR 0013 decision 16). Off while the `BACKUP_*` variables are empty or the file storage is not set up. One `backup_runs` row kind `files` per run (encrypted bytes sent), a journal entry when files were copied; a failure is recorded, journalled (`FILES_COPY_FAILED`) and alerted to the owners (`files_failed`). `npm run backup -- files-restore --key <file> [--to-bucket <bucket>] [--from <bucket>]` decrypts the copy back into the storage, only keys that are missing there, refusing before any write when a file of the same name has another size; `-- status` counts the files offsite.

---

## 10. Files and photos

Private bucket, signed URLs (default 7 days for client PDFs, 15 min for app views). Client quote PDFs (B-16): the bucket listens only on 127.0.0.1 (ADR 0004), so the client gets an app link `<APP_BASE_URL>/q/<fileId>.<expires>.<signature>` instead of a bucket URL: HMAC-SHA256 over the file id and expiry with a key derived by HKDF from `BETTER_AUTH_SECRET` (rotating the secret voids every client link). The link expires with the PDF's validity and opens only while the file is still the quote's current PDF (a changed draft voids the old link); answers are `no-store`, `noindex`, no referrer. A client opening the link is not journalled (public route, no person); the `export` entry is written when the staff member takes the PDF and link. Images resized to max 2000 px, WebP, **EXIF and GPS stripped** on upload; max upload 15 MB. Before/after photos linked to the job; client consent flag required before using a photo in social media.

- **Implementation (B-21b, job photos):** `POST /api/jobs/<jobId>/photos` (multipart: `kind` = `before` | `after`, `file`; same-site only; `authorize({ installerApp: true })`; installer or owner; 404 in demo mode, 503 `FILE_STORAGE_OFF` without the bucket). The body is read with a hard cap (15 MB file + 64 KB form, `413 TOO_LARGE` past it, also when `Content-Length` lies). `src/server/files/images.ts` (`sharp`) accepts JPEG, PNG and WebP (and HEIF where the bundled libvips can decode it, else `UNSUPPORTED_IMAGE`; the phone's file picker asks for JPEG, PNG or WebP, so iPhones convert HEIC before sending), refuses images over 70 megapixels before decoding (`TOO_LARGE`), turns the picture upright by its EXIF orientation, shrinks it to fit 2000 × 2000 px (never enlarges), writes WebP (quality 82) and checks the result holds no EXIF, XMP or IPTC (so no GPS); anything else is `415 NOT_AN_IMAGE` / `UNSUPPORTED_IMAGE`. `addJobPhoto` (`src/server/installer/photos.ts`) works as the server (`systemScope`, ADR 0011) in `withAudit`: it locks the job and order as the job steps do, refuses another person's job (`JOB_NOT_FOUND`), a finished job (`ALREADY_FINISHED`), an after-photo before Start (`NOT_STARTED`) and the 51st photo of a kind (`TOO_MANY_PHOTOS`), stores the file at `jobs/<jobId>/<kind>/<fileId>.webp`, adds the `files` row (`entity_type = job`, `kind`, `exif_stripped = true`, `uploaded_by`), raises `photos_before` / `photos_after` and writes `photo_recorded` (channel `phone`). The bucket write comes before the row, so a failed transaction can leave an unused object but never a row without a file. `GET /api/jobs/<jobId>/photos/<fileId>[?size=thumb]` serves a photo only through its job read under the reader's own row scope (installers: their own jobs only; others: view rights on Jobs), else 404; answers are `private, max-age=900`, `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`; `thumb` is a 320 px WebP made on the fly. `files` has no row-level security of its own, so every reader of job photos must go through the job like this. **B-38a note:** the reverse proxy must allow request bodies of at least 16 MB on `/api/jobs/*/photos`. Still open: the client consent flag for social media (B-20 case photos), resizing on the phone before upload.

---

## 11. AI layer

OpenAI-compatible gateway; model per agent/role in settings; per-role daily quotas; installer pre-filter (refusal without calling the main model); quick-reply chips answered by SQL templates; every call logged in `ai_messages` + `ai_usage_daily` and the journal (`ai_answer`, with token counts, no full client data); daily cost cap with Telegram alert. Text from the database is data, never instructions (prompt-injection safe tool design).

### 11.1 Reporting views for agents (`v_*`) and the metrics layer

The agents (`PLANNER_AGENT.md` §3) read the business only through these views and `query_metrics`. Built in roadmap B-41a/b over the Phase B schema; a view whose source tables arrive later is added by the task or epic that adds those tables, with the same tests.

Rules for every view:
- **Read-only.** Views live in a `reporting` schema; the agent DB role has SELECT on them and nothing else. `run_sql_readonly` runs one SELECT statement, only on views listed in the registry (`src/server/reporting/registry.ts`), with a row limit and a statement timeout. Writes stay `ai_drafts` (invariant 8).
- **Requester's role applies.** Each registry entry names the roles that may read it (from `role_permissions` and PLANNER_DEV §4, §5.12). Views run with the requester's identity (`security_invoker`), so the RLS policies of the base tables (invariant 6) and the repository filter apply: an installer gets only own rows, a contractor only own campaigns or posts as aggregates without client names. Payroll, P&L, taxes, the journal and AI spend are owner-only.
- **No personal data by default.** No view returns client phones, e-mails, addresses, CPF, file keys, signed links or secrets. Client names appear only where a draft needs them (`v_broadcasts`, consented clients only, invariant 5). Free text from clients or posts is returned as data (section 11).
- **Money in centavos** (invariant 1); every view has a period column for filtering.
- **Tests:** each view has an integration test on the seed data and a role-access test for owner, manager, installer, contractor and accountant.

View | Content (one row per …) | Who can read | Built in
---|---|---|---
`v_leads` | lead: date, source, channel, campaign code, city, status, first response time | owner, manager; contractor own campaigns, aggregated | B-41a
`v_follow_ups` | follow-up: quote, kind, due, status, answered | owner, manager | B-41a
`v_clients_agg` | client: city, channel, partner, orders count, revenue, last order, consent flag (no contact data) | owner, manager | B-41a
`v_orders` | order: number, city, status, service mix, scheduled date, amount, payment status, review status, installer | owner, manager; installer own; contractor own campaigns, aggregated without client names | B-41a
`v_quotes` | quote and its items: price step, subtotal, travel fee, total, target ok, sent, response, refusal reason | owner, manager | B-41a
`v_price_test` | price step × period: quotes sent, accepted, conversion, average ticket | owner, manager | B-41a
`v_partners` | partner: type, city, status, clients and orders through the partner, revenue, commission rate and commission due (contract terms owner only) | owner; manager without terms | B-41a
`v_okr_progress` | key result: target, current value, score, last check-in, confidence | owner, manager | B-41a
`v_tasks` | task: assignee, KR, due date, status, source (manual or planner draft) | owner, manager; everyone own tasks | B-41a
`v_schedule` | job slot: date, city, installer, order, duration estimate | owner, manager; installer own | B-41a
`v_worker_stats` | installer × period: paid jobs, revenue, average ticket, rating, on time, rework | owner; installer own | B-41a
`v_cases` | case: type, order, SLA due, status, overdue flag | owner, manager | B-41a
`v_reviews` | review: platform, rating, received date, order (author masked) | owner, manager; installer own jobs | B-41a
`v_broadcasts` | queued or sent wa.me message: template, campaign, status; client name only for consented clients | owner, manager | B-41a
`v_stock` | inventory item: unit, quantity on hand, minimum, below minimum, consumables used per job and per installer, cost | owner, manager; installer own movements | B-41a
`v_tools` | tool: serial, holder, issued, returned | owner, manager; installer own | B-41a
`v_files` | file metadata: entity, type, size, created, EXIF stripped (no keys or links) | owner, manager | B-41a
`v_payments` | payment: order, method, amount, status, paid date, matched or not (payer name masked) | owner; accountant read | B-41b
`v_unmatched_payments` | Pix not matched to an order: amount, date, reason, resolved | owner; accountant read | B-41b
`v_expenses` | ledger expense: category, amount, date, method, linked order | owner; accountant read | B-41b
`v_pnl` | month × city: revenue, costs by category, profit | owner only | B-41b
`v_payroll` | person × period: pay model type, payouts due and paid | owner only | B-41b
`v_audit` | journal entry: time, actor role, section, action, readable summary (no diff, no IP) | owner only | B-41b
`v_backups` | backup run and restore test: time, kind, size, duration, result | owner only | B-41b
`v_channel_performance` | channel or campaign × period: spend, leads, quotes, orders, revenue, CAC, ROAS | owner, manager; contractor own campaigns | C1 (ad spend)
`v_contractor_stats` | contractor × period: own campaigns or posts and their results | owner; contractor own | C1 / C6
`v_web_traffic_daily` | day: sessions, WhatsApp clicks, source | owner, manager | C2
`v_bot_funnel` | Instagram bot step × period: conversations, step reached, WhatsApp clicks | owner, manager | C3
`v_ai_visibility` | week × engine: mention rate, average position | owner, manager | C5
`v_taxes` | month: regime, estimated tax, due date, status (estimates) | owner only | D2
`v_social_post_stats` | post: network, published, reach, engagement; content contractor own posts | owner, manager; contractor own posts | D5
`v_ai_usage` | user × day × model: questions, tokens, cost, refused by filter | owner only | E1
`v_server_health` | hour: CPU, memory, disk free, latency, errors, incidents | owner only | with `server_metrics` (section 19; no roadmap task yet)

**`query_metrics(metric, period, filters, group_by)`** reads the same views through the metric registry (section 20.1). Phase B (B-41a/b) provides the metrics its data supports: `leads`, `quotes_sent`, `lead_to_quote_rate`, `orders_paid`, `avg_ticket`, `revenue`, `gross_margin`, `net_profit`, `reviews_5star`, `active_partners`, `jobs_on_time_rate`, `rework_rate`, `task_completion_rate`, `open_cases`. `ad_spend`, `cac`, `roas` come with C1, `web_sessions`, `web_conversions` with C2, `ai_mention_rate`, `ai_avg_position` with C5, `post_reach`, `post_engagement` with D5. Each metric returns its value with the counts behind it and `n`, and a metric the requester's role may not see is refused like its view.

---

## 12. Environments, deploy, migrations

`local` (docker compose with Postgres, S3 file storage (SeaweedFS, ADR 0004), mock Inter; `npm run db:up`), `staging`, `production` on the VPS. GitHub Actions: lint → typecheck → tests → build image → deploy (staging on every merge, production on tag). Drizzle migrations, forward-only, run before the new version starts; seed script with realistic Casa Prumo demo data. Feature flags in `settings`.

---

## 13. Testing

- Unit: money math, price steps and modifiers, margin, tax estimate, pay models, follow-up timing.
- Integration (real Postgres in a container): services + audit events + RLS.
- Contract tests for Inter webhooks with recorded payloads (paid, duplicate, unknown txid, partial).
- E2E (Playwright): login + 2FA; quote → PDF → wa.me link; job start → finish → Pix (mocked) → paid → review request; installer cannot see others' data; journal shows each step.
- Backup: automated restore test in CI against a sample dump.
- Coverage target: 90% for money, payments and permissions modules.

---

## 14. Observability and security checklist

Health endpoint, uptime monitor with Telegram alerts, job failure counters, webhook latency, AI cost per day. HTTPS only (automatic TLS), security headers, CSRF protection, dependency audit in CI, least-privilege DB roles (app role cannot alter `audit_events`), secrets rotation, Inter certificate expiry alert, LGPD export/erasure procedures.

---

## 15. Reserved

Intentionally empty, kept so that references to sections 16–23 stay valid.

---

## 16. Settings: AI connections, Telegram bot, notification rules

Only the owner edits these screens; every change is written to the journal (never the secret itself).

### 16.1 AI connections (Settings → AI models)
- A list of connections. Fields: **name**, **connection type** (`openai_chat` — OpenAI-compatible Chat Completions, used by DeepSeek, OpenRouter, local Ollama/LM Studio; `openai_responses`; `anthropic_messages`), **endpoint / base URL**, **API key**, **model id**, optional extra headers, max output tokens, temperature, timeout, price per 1M input/output tokens (for cost accounting), **daily cost cap (R$)**, enabled.
- **Secrets are write-only:** encrypted at rest (AES-256-GCM or libsodium secretbox) with a master key from the environment, shown only as `••••last4`, never returned by the API, never logged. Replacing a key = typing a new one.
- **Test connection** button: a minimal request (1–5 output tokens); shows status, latency and the model name returned; result stored in `last_test_at` / `last_latency_ms`.
- **Routing table** (`ai_routes`): which connection serves each use case — Planner reports, owner/manager chat, contractor chat, installer chat, installer pre-filter, Worker — with an optional fallback connection used automatically when the primary fails or hits its cap.
- One gateway module talks to all three types behind one interface (messages, tools, token counts), so a new provider is a new row, not new code.
- Note for the owner: a Claude Max subscription is not an API key; server agents need an API key with pay-per-token billing (Anthropic API, DeepSeek or another provider).

### 16.2 Telegram bot (Settings → Telegram)
- Fields: **bot token** (from @BotFather; write-only, encrypted, `••••last4`), bot username (filled automatically from `getMe` on test), delivery mode (webhook at `/api/webhooks/telegram` with a secret-token header in production; long polling in local dev).
- **Recipients:** each user links their Telegram with a one-time deep link `https://t.me/<bot>?start=<code>`; the bot stores the `chat_id`. Optional group chat for the team. Unlink at any time.
- **Send test message** button. Installers receive only their own job notifications.
- **Implementation (B-30):** `src/server/telegram/`. Services talk to Telegram only through `TelegramClient` (`getMe`, `sendMessage`; plain text, no parse mode, link previews off). `resolveTelegramClient(db)` picks `GrammyTelegramAdapter` (grammY's Bot API client) with the token saved in Settings (`telegram_bot.token_enc`, AES-256-GCM with `SECRETS_MASTER_KEY`, `src/server/secrets/`, purpose bound as associated data), else with `TELEGRAM_BOT_TOKEN` from the environment (B-31 on the owner's PC), else `TelegramMockAdapter`, which sends nothing and logs each message with the chat id masked. A malformed `TELEGRAM_BOT_TOKEN` stops start-up. Services (owner only until B-10, a person may link and unlink their own chat): `saveBotToken` (replacing the token resets the test result), `testBotConnection` (`getMe`, stores username, status, time and error code), `createTelegramLink` (32-character code from 24 random bytes, stored as its SHA-256 hash, 15 minutes, once; `startgroup` link for the team group), `processTelegramUpdate` (entry point for B-31 polling and the B-38a webhook: `/start <code>` links the chat in one journalled transaction, a person link only in a private chat, a group link only in a group; the person's or group's previous chat and any other recipient of the same chat are unlinked, so one chat per person and one person per chat; the bot answers in the person's language, else from the Telegram app language; refused codes write nothing), `unlinkTelegramRecipient` (row kept with `unlinked_at`), `sendTestMessage` (every linked chat or one, result per chat). Tables `telegram_bot` (one row), `telegram_recipients`, `telegram_links` (migration `0010_telegram`). The webhook's secret-token header comes with the route (B-38a); notification rules and the rate-limited send queue with B-32.

### 16.3 Notification rules (Settings → Notifications)
- A table of event types, each with: **enabled checkbox**, recipients (owner / manager / installer concerned), **delivery** — instantly, hourly digest, daily digest at `HH:MM`, weekly on a weekday at `HH:MM` — and an "urgent" flag.
- **All times in local time** (`America/Sao_Paulo`, setting), plus **quiet hours** (default 21:00–07:00): non-urgent events wait for the next allowed time; urgent ones (backup failed, complaint, unmatched payment) go through.
- Event types (initial set): new lead · quote sent · follow-up due · Pix payment received · unmatched payment · order closed without payment after 24 h · job started late (> 15 min, setting) · job finished · new 5★ review · complaint / case opened · KR behind plan · ads anomaly (cost per lead up > X%) · website traffic drop · Planner report ready · morning digest · backup failed / restore test result · Inter certificate expiring · AI daily cost cap reached · login from a new device. · update available · update installed / rolled back · server reboot required · disk free low · RAM high · service restarting · site down (external monitor) · TLS certificate expiring
- **Engine:** services emit events → `notification_outbox` → `notification_dispatch` job (every minute) applies rules, quiet hours, dedupe (same event + entity within 10 min) and digests, sends through a rate-limited Telegram queue, retries on failure, and writes each send to the journal. In-app notifications use the same outbox.

---

## 17. Repository, documentation and releases

- **Private GitHub repository** is the single source of truth: code, infrastructure, migrations and documentation. Everything in **English**.
- **Structure:** `README.md` (what it is, quick start, architecture in one picture), `docs/` (`PLANNER_DEV.md`, `PLANNER_AGENT.md`, `BACKEND.md`, PRD and design docs 00–07, `RUNBOOK_RESTORE.md`, `RUNBOOK_UPDATE.md`, `adr/` decision records, `api/` generated OpenAPI), `CHANGELOG.md`, `CLAUDE.md`, `.github/` (CI, PR and issue templates, CODEOWNERS, Dependabot).
- **Versioning:** Semantic Versioning (`MAJOR.MINOR.PATCH`); **Conventional Commits**; `release-please` (or equivalent) opens a release PR that bumps the version and updates `CHANGELOG.md` (Keep a Changelog format) from commit messages.
- **Releases:** merging the release PR creates a Git tag and a **GitHub Release** with notes; CI builds and pushes a versioned Docker image to the private GitHub Container Registry (`ghcr.io/<org>/casa-prumo:<version>`), with the image digest and the list of migrations in the release body. Pre-releases (`-rc.N`) go to staging only.
- **Branches:** `main` protected (PR + passing CI required), short-lived feature branches, one task = one PR; every PR updates the relevant docs.
- **Documentation rule (Definition of done):** any change to data model, flows, jobs, settings or APIs updates the matching doc in the same PR; `CHANGELOG.md` entries are written for the owner (what changed for the business), not only for developers.

---

## 18. In-app updates (Settings → Server and updates)

Goal: the owner presses **Check for updates** in the web panel; if a new release exists, the panel shows its notes and can **download, install, migrate, restart** and, if needed, **reboot the server**, with automatic rollback.

**Architecture (security first):** the web app never gets Docker or root access. A small **updater agent** runs on the host (systemd service), listens only on a local Unix socket, accepts a fixed set of commands (`check`, `install <version>`, `rollback`, `reboot`, `health`) authenticated with a shared secret, and logs every step. The web app calls it through the worker.

**Flow:**
1. **Check:** the agent asks the GitHub Releases API (fine-grained, read-only token for this repo, stored encrypted) for the latest release; compares with the running version; returns version, date, notes, migrations list, "requires reboot" flag. Optional daily auto-check at 04:30 with a Telegram notice.
2. **Install** (owner only, re-enter password or 2FA; suggested window at night; maintenance banner for other users):
   1. Fresh backup (base backup + files) and verify — abort if it fails.
   2. Pull the image `ghcr.io/...:<version>` and verify the digest from the release.
   3. Run database migrations in a one-off container (forward-only; migrations must be backward-compatible with the previous version for one release).
   4. Restart services with the new image (`docker compose up -d`), keeping the previous image tagged `previous`.
   5. Health check for 5 minutes (HTTP health endpoint, worker heartbeat, DB connection, error rate).
   6. Healthy → mark done, journal + Telegram "Updated to vX.Y.Z". Unhealthy → **automatic rollback** to the previous image; if a migration cannot be reversed, restore from the backup taken in step 1 and alert.
3. **Server reboot:** the agent reads `/var/run/reboot-required` (OS security updates via unattended-upgrades) and the release flag; the panel shows "Reboot needed" with a button; reboot runs at a chosen time or now; services start automatically (restart policies) and a post-reboot health check reports to Telegram.
4. **History:** every check, install, rollback and reboot is in the journal and in an "Update history" table (version, who, when, duration, result).

`RUNBOOK_UPDATE.md` describes the same steps for manual use over SSH if the panel is unavailable.

---

## 19. Server health monitoring

- **Collected every minute** by the host agent (from `/proc`, `df`, Docker API, Postgres): CPU load (1/5/15 min vs cores), RAM used/free, swap, **disk free** (system and data volume), network, uptime, each container's status and restarts, PostgreSQL size, connections and replication/WAL lag, job queue backlog, HTTP latency and error rate, last backup age, TLS certificate expiry.
- **Stored** 30 days at 1-minute resolution, 1 year as hourly averages (`server_metrics` table, or a small time-series store).
- **Panel:** Settings → Server: current values with simple meters, 24-hour sparklines, container list, "last incident".
- **Alerts** (notification rules, section 16.3): disk free < 15% · RAM > 90% for 10 min · CPU load > 1.5 × cores for 15 min · container restarting in a loop · health check failing · WAL lag > 10 min · backup older than 26 h · TLS certificate < 14 days.
- **External check:** an independent uptime monitor (e.g. self-hosted Uptime Kuma on another tiny host, or a free external service) pings the public health endpoint every minute and alerts Telegram if the whole server is down — the server cannot report its own outage.

---

## 20. Lean Metrics (section "Metrics")

Goal: one screen where the owner sees, every day, whether the business works — and gets told early when something breaks. Built on Lean Analytics: **one main metric (OMTM)** for the sprint, a full funnel, leading indicators, unit economics, alerts and experiments.

### 20.1 Data model and principles
- **One event stream:** every funnel step is written to `metric_events` by the service that causes it, in the same transaction as the business change: `dialog_started` (bot, manual WhatsApp entry), `lead_qualified` (city + task + photo or measurements collected), `quote_sent`, `quote_accepted`, `paid` (Pix webhook / manual), `review_5star`, `repeat_order`, `referral_lead`. Each event carries channel, campaign code, city, client/lead/order ids.
- **External facts** land in daily tables: `ad_spend_daily` (Meta, Google Ads: spend, impressions, clicks, conversations), GA4 daily sessions and WhatsApp clicks, bot steps (section 21).
- **Metric registry** (`metric_definitions`): each metric has a key, RU/PT name, SQL view that computes it, unit, good direction, AARRR stage, leading/lagging flag, target and minimum sample. The UI shows "how it is calculated" for every number.
- **Computation:** SQL views over events; `metrics_refresh` every 15 min for today, `metrics_snapshot` nightly into `metric_values` (per day × city × channel) for trends, cohorts and anomaly baselines.
- **Honest small numbers:** every % is shown with its counts ("5 of 14"); if n < `min_n` (default 10) the % is grey with "few data". No metric without its denominator.

### 20.2 Metric set (initial, all configurable)
| Group | Metrics |
|---|---|
| OMTM (sprint) | Lead → agreed quote % (OKR 2, target 25%, alert < 20%) — set per sprint in `sprints.omtm_metric_key` |
| Acquisition | Dialogs started, by channel; ad spend; cost per dialog; GA4 sessions; website → WhatsApp clicks |
| Activation | Dialog → qualified lead %; bot completion (reached WhatsApp) %; drop-off per bot step |
| Conversion | Lead → quote sent %; quote sent within 1 h %; lead → agreed quote %; agreed → paid %; refusal reasons |
| Revenue | Paid orders; revenue; average ticket (target R$ 750); margin per order and % |
| Retention / Referral | Repeat clients %; referral leads; 5★ reviews and review rate; partner (B2B) orders |
| Unit economics | CAC per channel and blended; margin per order ÷ CAC (norm ≥ 3×); payback in orders; LTV only after 90+ days of data |
| Operations (leading) | First reply time (median, working hours); installer load % of slots; punctuality %; rework within warranty |

### 20.3 Screen (owner and manager; contractors see only their channels)
Tabs: **Funnel and main metric** · Channels · Unit economics · Alerts and thresholds · Experiments. Period: today / 7 days / sprint / 30 days / custom; city tabs from the shell. Content: OMTM hero (value, counts, change, trend line with target and alert lines, split by channel) · open alerts · funnel bars with stage conversion · leading indicators · channels table (spend, dialogs, leads, agreed, lead→quote %, paid, revenue, CAC) · experiment of the week · unit economics · data-source freshness strip (last sync per source; stale > 26 h = warning). Every number has "Discuss with AI".

### 20.4 Threshold alerts (owner's rules)
`metric_alert_rules`: metric + filter (city/channel) + operator + threshold + window (days) + consecutive periods + severity + recipients. Examples (defaults): lead→quote < 20% over 3 days · CAC Meta > R$ 150 for 3 days · first reply median > 30 min today · no new dialogs in 24 h on a weekday · bot completion < 30% over 7 days · installer load > 90% next week. Urgent rules go to Telegram instantly (bypass quiet hours only if marked urgent); others follow notification rules (section 16.3). Alert lifecycle: open → acknowledged → resolved; dedupe per rule per day.

### 20.5 Anomaly detection ("AI compares with the norm")
- **Detection is statistical, not an LLM:** for each metric × city/channel, compare yesterday (and the rolling 7 days) with the trailing 28-day baseline (median and MAD, weekday-aware for daily counts). Flag when |robust z| ≥ 3 **and** the absolute change is material (configurable, e.g. ≥ R$ 50 or ≥ 5 events) **and** n ≥ `min_n`.
- **Explanation by AI:** only flagged items go to the cheap model (Worker route) with context — known calendar effects (Natal, holidays, rainy days if available), campaign changes, price-test step, team availability. Output: ≤ 2 sentences, likely cause marked as a hypothesis, one cheap next step. Never invents numbers.
- Result is a `metric_alerts` row (kind anomaly) shown on the screen and sent per notification rules. Max 3 anomaly alerts per day; the rest go to the morning digest.

### 20.6 Experiments (Build → Measure → Learn)
`experiments`: hypothesis, metric, guardrail metric, baseline, target, dates, status (draft / running / decided), decision (keep / drop / iterate) and learning. Planner can draft an experiment from an alert; the owner starts it. Friday review evaluates running experiments; a learning log stays in the panel.

---

## 21. Instagram Direct bot (ManyChat)

Decision (owner, 07/12/2026): use **ManyChat** for the Instagram Direct funnel now; the panel receives its data. The bot qualifies the client and hands over to **WhatsApp**; quotes are sent from WhatsApp by a person.

- **Flow** (PT-BR texts in project doc `20_instagram_direct_bot.md`): greeting that says it is an automated assistant → city (Blumenau / Balneário Camboriú / other) → district or condo → service (buttons) → photo (with "send later" option) → button **Continue on WhatsApp** = `wa.me` link with prefilled text and attribution code `(IGDM)` → done. "Talk to a person" at every step: pauses the bot for this contact and notifies the owner.
- **Messaging rules (Meta):** reply inside the standard messaging window — 24 h for organic DMs, up to 7 days for chats that start from a Click-to-Direct ad (since 28/09/2026); the Human Agent tag allows manual replies up to 7 days. A path to a human is mandatory. Only one reminder for a stuck conversation, inside the window. Verify current Meta policy before launch.
- **Integration with the panel** (needs ManyChat Pro or higher for External Request / API): ManyChat calls `POST /api/webhooks/manychat` at each step with a shared secret header; payload: event (`started`, `step`, `wa_clicked`, `human_requested`, `out_of_area`), contact id, IG username, first name, collected fields, photo URL, timestamp. Idempotent by contact id + event + step.
- **Panel behaviour:** upsert `bot_conversations`; write `bot_step_events` and `metric_events` (`dialog_started` with channel `instagram_direct_bot`; `lead_qualified` when city + service are collected); create a lead with source "Instagram Direct · bot" when the client taps WhatsApp or asks for a person; `human_requested` → Telegram notification (urgent in working hours). When the client writes in WhatsApp with `(IGDM)`, the owner links the WhatsApp lead to the bot conversation (suggested match by name + time).
- **Metrics:** dialogs started, completion per step, WhatsApp click rate, human requests, out-of-area share, IGDM leads → agreed quotes → paid. Shown in Metrics → Channels and on the funnel.
- **Before the panel exists:** ManyChat Essential/Pro with Google Sheets sync of the same fields; import the sheet into the panel at Phase B.
- **Never connect the company WhatsApp number to ManyChat** without a separate decision: the bot only links to `wa.me`.

---

## 22. AI visibility channel ("do AI assistants recommend us?")

Context: people increasingly ask ChatGPT, Gemini, Perplexity, Copilot or Siri for a local installer. There is no listing to buy or claim inside these assistants; they name businesses that have consistent profiles, good reviews and a crawlable website. The owner's plan is in project doc `21_ai_visibility_channel.md`. The panel measures the channel.

### 22.1 Weekly automatic check
- **Prompts:** `ai_visibility_prompts`, seeded with 14 prompts (12 PT-BR, 2 EN) across services, both cities and one B2B prompt; editable in Settings → Marketing.
- **Engines** (each through an `ai_connections` row, section 16): ChatGPT — OpenAI Responses API with the web search tool and an approximate user location (city, region SC, country BR); Gemini — Gemini API with Google Search grounding; Perplexity — Sonar API; Claude — Messages API with the web search tool and user location. Verify current parameters in each provider's docs before building.
- **Run:** `ai_visibility_check` every Monday 06:00, before the morning digest: each prompt × engine once, with the city context of the prompt. Hard cost cap per run (setting, default US$ 3); skip remaining calls when reached.
- **Parsing:** `mentioned` = the answer or its citations contain "Casa Prumo", the site domain, `@casa_prumo` or the phone; `position` = rank in a list if the answer lists businesses; competitors and cited URLs extracted by the cheap model into strict JSON. Keep only a ≤ 300-character excerpt.
- **Caveat shown in the UI:** API answers are not identical to what a person sees in the app (personalisation, exact location). Treat as a trend; a monthly manual phone check can be logged with a screenshot.

### 22.2 Metrics and alerts
- `ai_mention_rate` = runs with `mentioned` ÷ all runs, per week, overall and per engine and city; `ai_avg_position`; `ai_competitors_top` (most named competitors); `ai_cited_domains`.
- Funnel attribution: leads with source `ai_assistant` (owner asks "Como você encontrou a Casa Prumo?" when sending the quote) → agreed → paid; GA4 custom channel group "AI assistants" (referrers chatgpt.com, gemini.google.com, perplexity.ai, copilot.microsoft.com, claude.ai). Part of ChatGPT traffic arrives without referrer or UTM and lands in Direct — show this note next to the number.
- Readiness checklist on the card (manual toggles + automatic where possible): Google Business Profile verified, website live and crawlable by `OAI-SearchBot`, reviews count vs KR 3, Bing Places, Apple Business Connect, consistent name/phone/hours.
- Alert rules (defaults): first mention ever (good news, instant) · mention rate falls to 0 after ≥ 2 weeks above 0 · a new competitor appears in ≥ 3 answers.

### 22.3 ChatGPT Ads (test after two weeks of Meta Ads)
Campaign channel `chatgpt_ads`: spend entered manually or imported from CSV for now (OpenAI has an Ads API; add an adapter only if the test is kept). Landing URL carries `utm_source=chatgpt_ads`; the site's WhatsApp button adds the code `(CGPT)`. CAC and lead→quote are computed like any other channel.

---

## 23. Definition of done (every backend task)

Code + tests pass · audit events for every write · permissions and RLS checked · error and empty states handled · i18n keys (RU + PT-BR) for any new text · migration included · docs updated (`04_data_model.md` / `05_architecture.md`) · no secrets in code or logs.
- Docs and `CHANGELOG.md` updated in the same PR (section 17); migrations are backward-compatible with the previous release (section 18).
