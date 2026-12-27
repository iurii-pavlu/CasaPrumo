-- S1 (docs/plans/s1-refunds.md): the agents' payment views show what each payment kept. A payment's
-- amount stays the money that came in; refunded_cents (new, last) is the part of it given back by live
-- refunds (a refund the owner cancelled counts for nothing), so amount_cents - refunded_cents is what
-- the payment still holds. CREATE OR REPLACE keeps the views' owner and grants; the new column comes last.
CREATE OR REPLACE VIEW reporting.v_payments WITH (security_barrier = true) AS
SELECT
  p.id AS payment_id,
  o.number AS order_number,
  ci.slug AS city,
  p.method::text AS method,
  p.amount_cents,
  p.status::text AS status,
  p.paid_at,
  (p.paid_at AT TIME ZONE 'America/Sao_Paulo')::date AS day,
  p.order_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM unmatched_payments u WHERE u.payment_id = p.id AND u.resolved_at IS NULL
  ) AS matched,
  p.payer_name_masked,
  coalesce((SELECT sum(r.amount_cents) FROM payment_refunds r
            WHERE r.payment_id = p.id AND r.reversed_at IS NULL), 0)::bigint AS refunded_cents
FROM payments p
LEFT JOIN orders o ON o.id = p.order_id
LEFT JOIN cities ci ON ci.id = o.city_id;
--> statement-breakpoint
CREATE OR REPLACE VIEW reporting.v_unmatched_payments WITH (security_barrier = true) AS
SELECT
  u.id AS unmatched_id,
  p.amount_cents,
  p.paid_at,
  (p.paid_at AT TIME ZONE 'America/Sao_Paulo')::date AS day,
  u.reason::text AS reason,
  u.resolved_at IS NOT NULL AS resolved,
  u.resolved_at,
  o.number AS order_number,
  coalesce((SELECT sum(r.amount_cents) FROM payment_refunds r
            WHERE r.payment_id = p.id AND r.reversed_at IS NULL), 0)::bigint AS refunded_cents
FROM unmatched_payments u
JOIN payments p ON p.id = u.payment_id
LEFT JOIN orders o ON o.id = p.order_id;
