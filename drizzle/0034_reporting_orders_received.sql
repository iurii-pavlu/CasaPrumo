-- S1 (docs/plans/s1-refunds.md): the agents' order view counts received money, confirmed payments
-- less their live refunds (a refund the owner cancelled counts for nothing), as the app does. The column keeps its name (confirmed_cents), so the registry
-- and saved questions still work; CREATE OR REPLACE keeps the view's owner and grants.
CREATE OR REPLACE VIEW reporting.v_orders WITH (security_barrier = true) AS
SELECT
  o.id AS order_id,
  o.number AS order_number,
  o.created_at,
  (o.created_at AT TIME ZONE 'America/Sao_Paulo')::date AS day,
  ci.slug AS city,
  o.status::text AS status,
  coalesce(s.services, ARRAY[]::text[]) AS services,
  o.scheduled_at,
  o.final_amount_cents,
  coalesce(pay.confirmed_cents, 0)::bigint AS confirmed_cents,
  CASE
    WHEN o.status = 'paid' THEN 'paid'
    WHEN coalesce(pay.confirmed_cents, 0) > 0 THEN 'partial'
    ELSE 'none'
  END AS payment_status,
  o.paid_at,
  o.review_status::text AS review_status,
  o.lost_reason::text AS lost_reason,
  coalesce(i.installers, ARRAY[]::text[]) AS installers
FROM orders o
LEFT JOIN cities ci ON ci.id = o.city_id
LEFT JOIN LATERAL (
  SELECT array_agg(DISTINCT sv.code ORDER BY sv.code) AS services
  FROM quote_items qi
  JOIN services sv ON sv.id = qi.service_id
  WHERE qi.quote_id = (
    SELECT q.id FROM quotes q WHERE q.order_id = o.id AND q.deleted_at IS NULL ORDER BY q.created_at DESC, q.id LIMIT 1
  )
) s ON true
LEFT JOIN LATERAL (
  SELECT
    (SELECT sum(p.amount_cents) FROM payments p WHERE p.order_id = o.id AND p.status = 'confirmed')
    - coalesce((SELECT sum(r.amount_cents) FROM payment_refunds r JOIN payments p ON p.id = r.payment_id
                WHERE r.order_id = o.id AND p.status = 'confirmed' AND r.reversed_at IS NULL), 0) AS confirmed_cents
) pay ON true
LEFT JOIN LATERAL (
  SELECT array_agg(u.name ORDER BY u.name) AS installers
  FROM order_installers oi
  JOIN users u ON u.id = oi.user_id
  WHERE oi.order_id = o.id
) i ON true
WHERE o.deleted_at IS NULL;
