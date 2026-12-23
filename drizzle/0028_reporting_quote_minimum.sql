-- Quotes in the agents' views: the amount that brings an order with washing up to its minimum (B-50),
-- so total = subtotal + modifiers + minimum top-up + travel fee there too. A replaced view keeps its
-- owner, its grants and its columns' order, so the new column comes last; its options are reset, so the
-- security barrier is named again. The rest is as in 0023.
CREATE OR REPLACE VIEW reporting.v_quotes WITH (security_barrier = true) AS
SELECT
  q.id AS quote_id,
  o.number AS order_number,
  ci.slug AS city,
  ps.code::text AS price_step,
  q.created_at,
  (q.created_at AT TIME ZONE 'America/Sao_Paulo')::date AS day,
  q.subtotal_cents,
  q.modifiers_cents,
  q.travel_fee_cents,
  q.total_cents,
  q.target_ok,
  q.sent_at,
  q.valid_until,
  q.response::text AS response,
  q.responded_at,
  q.refusal_reason::text AS refusal_reason,
  coalesce(it.items, '[]'::jsonb) AS items,
  q.minimum_top_up_cents
FROM quotes q
JOIN orders o ON o.id = q.order_id
LEFT JOIN cities ci ON ci.id = o.city_id
LEFT JOIN price_steps ps ON ps.id = q.price_step_id
LEFT JOIN LATERAL (
  SELECT jsonb_agg(
           jsonb_build_object('service', sv.code, 'qty', qi.qty, 'unit_price_cents', qi.unit_price_cents)
           ORDER BY qi.position
         ) AS items
  FROM quote_items qi
  JOIN services sv ON sv.id = qi.service_id
  WHERE qi.quote_id = q.id
) it ON true
WHERE q.deleted_at IS NULL AND o.deleted_at IS NULL;
