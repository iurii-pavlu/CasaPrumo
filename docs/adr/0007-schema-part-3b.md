# ADR 0007 — Core schema part 3b (the rest): where it differs from BACKEND.md §2

Status: accepted · 15/12/2026 · task B-05b

## Context

B-05b builds the remaining core tables of `docs/BACKEND.md` §2: messaging (`message_templates`, `message_queue`, `follow_ups`, `review_requests`), service (`cases`, `reviews`), goals (`objectives`, `key_results`, `checkins`, `tasks`), operations (`inventory_items`, `stock_movements`, `tool_assignments`) and the funnel event stream `metric_events` (§20.1). The services that write these rows come later: B-17, B-18, B-20, B-26, B-28, B-29, B-34, B-35, and the margin engine B-19 for consumables. The Phase A screens are the contract (B-06), so enum values copy the panel's keys where it has them, as in ADR 0005.

## Decision

Additions and changes (nothing in §2 is removed):

- New `sprints` (name, `starts_on`, `ends_on`, `omtm_metric_key`): §2 mentions `sprints.omtm_metric_key` and "the current 60-day sprint OKRs" but has no table. Objectives belong to a sprint (`objectives.sprint_id`), and `stages.okr_set_id` (B-02) now has its foreign key to `sprints` (the stage's current OKR set; `ON DELETE SET NULL`). The metric registry (`metric_definitions`) comes with B-34, so `omtm_metric_key` and `key_results.metric_binding` are plain text keys for now.
- Texts typed by people have a Russian and a Portuguese column (`objectives.title_ru/_pt` and `area_ru/_pt`, `key_results.label_ru/_pt`, `tasks.title_ru/_pt`); at least one is filled. The panel shows both languages, and Planner drafts come in both (PLANNER_AGENT §8).
- KR values (`target_value`, `current_value`, and `checkins.value`) are `bigint` in the KR's unit: a count, basis points for a percent (31% = 3100, BACKEND §1), centavos for money, 0 or 1 for a yes/no KR. `key_results.type` is `unit` with the panel's values `count`, `percent`, `moneyCents`, `boolean` (§2: number/pct/currency/bool). Scores are basis points of 1.0 (`score_bp`, 0.64 = 6400); confidence is 1–10 as on the check-in sheet. `key_results.score_bp` and `confidence` hold the last check-in.
- `tasks.status` is `todo`, `in_progress`, `scheduled`, `done` (the Goals list); `done` needs `done_at`. `tasks.source` is `manual` or `planner_draft`.
- `cases`: `opened_at` (with `sla_due_at` after it), `owner_id` (person responsible), `description`, `resolution`, `resolved_at` (resolved ⇔ its time), `created_by`, `deleted_at`. The case timeline is read from the activity journal of the case, so it has no table. Case photos go to `files` (entity `case`) with B-21b.
- `reviews`: `external_id` unique per platform, so a repeated Business Profile sync adds nothing twice; `client_id`; rating 1–5.
- `review_requests`: one per order; `message_id` (the prepared chat) and `review_id` (the review that came back); statuses `queued`, `sent`, `received`, `cancelled`, each with its time; stars only once received.
- `follow_ups`: one per quote and kind; status values copy the panel (`pending`, `sent_marked`, `cancelled`) with `sent_marked_at` / `cancelled_at`; `message_id` when the owner opened the chat.
- `message_templates`: `kind` (`marketing` or `service`, invariant 5), names and purpose in RU and PT, `variables` as a text array, `promo` (value of `{promo}`), `active`, `deleted_at`; code unique per language. Client-facing bodies are PT-BR.
- `message_queue`: `kind` copied from the rule it was prepared under, `order_id` for service messages, `opened_at` / `sent_marked_at` with the status, `wa_link` must be a `https://wa.me/` link. The consent check of invariant 5 stays in the service (B-35): consent can change after a chat is prepared.
- Operations: stock on hand is the sum of `stock_movements.qty`, so there is no quantity column to drift. Quantities are whole units (an item that is cut is counted in its smallest unit). `stock_movements.reason` is `opening`, `purchase`, `job_use`, `return`, `adjustment`; in or out matches the reason and `job_use` names the job; `unit_cost_cents` only on a purchase. `inventory_items.code` is the stable key (Phase A id) and `cost_cents` the unit purchase cost.
- New `tools` (name RU/PT, unique `serial`, `active`) and `tool_assignments.tool_id` instead of the text `tool, serial` of §2: a tool exists before anyone holds it, and its serial stays one record. One open assignment per tool; `returned_at` not before `issued_at`; `issued_by`.
- `metric_events`: `channel` uses the `lead_source` values (same as `leads.source`); `source` is `app`, `bot`, `webhook` or `job`; `idempotency_key` (unique, e.g. `paid:<payment id>`) so a replayed webhook or job never counts a step twice (BACKEND §1); order steps (`quote_sent`, `quote_accepted`, `paid`, `repeat_order`) need the order, `paid` its amount; `created_at` beside `ts` (when it happened vs when it was recorded).
- History tables: the app role may add rows to `metric_events`, `stock_movements` and `checkins` but not change or delete them (migration 0008). A correction is a new row (an `adjustment`, a new check-in). LGPD erasure runs as the owner of the tables (BACKEND §1, ADR 0016).

## Consequences

- B-06b/c read Goals, cases, stock and mailing from these tables; the demo seed loads the same story as the screens (sprint 1 from 26/11 with its 4 objectives and 7 KRs, the 8 week tasks, the 2 cases, the review of #0131, 6 templates, the REVISAO mailing, the follow-ups of #0142 and #0143, 5 consumables with their opening counts, 5 tools of which 4 were issued).
- B-28 recomputes KR progress from check-ins and bound metrics; B-34 adds the metric registry and writes events from the services.
- Row-level security (installers see their own stock moves and tools, contractors their aggregates) comes with B-11.
