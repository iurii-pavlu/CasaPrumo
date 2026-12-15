# ADR 0005 — Core schema part 2: where it differs from BACKEND.md §2

Status: accepted · 15/12/2026 · task B-04

## Context

B-04 builds `clients`, `leads`, `partners`, `services`, `price_steps`, `quotes`, `quote_items`, `orders`, `order_installers` and `jobs` from `docs/BACKEND.md` §2, and a seed that loads the Phase A demo set. The Phase A screens (the contract for B-06) need a few fields that §2 does not list, and two §2 fields do not fit the data as it is.

## Decision

Additions (nothing in §2 is removed):

- `orders.lead_id` (nullable): the lead an order came from, so channel, campaign and CAC per order (§4.5 margin, §20 funnel) need no guess.
- `orders.status` = the six board columns of Orders plus `awaiting_payment` (job finished, Pix not yet paid) and `partially_paid` (invariant 2). `orders.lost_reason` uses the same reasons as `quotes.refusal_reason` (PLANNER_DEV Appendix A). `orders.paid_at`: when the order became fully paid.
- `orders.number`: an identity column; shown as `#0142`.
- `jobs.scheduled_at`, `jobs.planned_minutes`: the week grid of Jobs (S-11) plans per job. `jobs.(order_id, installer_id)` references `order_installers`, so a job's installer is always on the order.
- `quotes.modifiers` (what was chosen), `modifiers_cents` and `responded_at`; the database checks `total = subtotal + modifiers + travel fee` (§4.2).
- `services.pt_phrase`, `upsell`, `combo`, `active`; `services.unit` is an enum (piece, meter, point, job).
- `price_steps.code` (base, plus20, plus40, plus60, b2b). Several steps are in force at once: the price test splits quotes across them (S-07).
- `clients.source` and `leads.source` are one enum (the sources of the new-lead form, with `ai_assistant` from §22); `clients.source_detail` only for `ai_assistant`.
- `order_installers.share_bp`: the shares of one order add up to at most 10000, checked by a deferred trigger at commit.

Changed:

- Enum values copy the keys the panel already uses (`src/demo/`), so the seed and the screens need no mapping: partner type `curtainShop` (§2 says `curtain_shop`), consent sources `whatsapp`, `leadForm`, `afterJob`. Statuses and sources that came from §2 stay snake_case. Renaming a value later takes a migration.
- `order_installers` share check: the trigger locks the order row (`FOR NO KEY UPDATE`) before it sums, so concurrent transactions on one order are checked in turn. Under REPEATABLE READ or SERIALIZABLE the service layer still has to retry on a serialization failure.
- `partners.price_list_id` → `partners.b2b_prices` (boolean). There is one price list with a B2B column (`services.b2b_price_cents`); a separate price-list table would be empty. If partner-specific lists are ever needed, a migration adds the table and the column.

Seed (`npm run db:seed`, `src/db/seed/demo.ts`):

- The demo keeps only day and month of a birthday; the seed stores the year 1990 (invented). Full phone numbers are invented from the masked ones (`+55 47 9····-4410` → `+5547900004410`).
- Order titles and user names are stored in Russian, as the owner types them.
- The week's 13 jobs belong to 11 orders that are not on the Orders board, so the database has 28 orders where the board shows 17; B-06 aligns the screens (phase-b.md §6.3). Only the 14 quotes of the price test and the draft of #0151 are seeded.
- The seed writes rows directly and no journal entries: it is demo data, not activity.

## Consequences

- Money stays integer centavos (`bigint`), shares and commissions basis points, with `>= 0` and range checks in the database.
- Row-level security for installers (invariant 6) comes in B-11; payments, Pix charges, payouts and commissions in B-05a and B-42.
