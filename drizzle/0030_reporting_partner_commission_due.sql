-- B-42f: v_partners gains the commission due (docs/BACKEND.md §11.1, phase-b §7): the partner's
-- commissions accrued and not yet paid, accruals, corrections (plus or minus) and top-ups together,
-- in centavos. Like the rate, it is filled only when the requester is the owner; the manager gets
-- the column empty (and row security on partner_commissions gives no one else a row anyway).
-- CREATE OR REPLACE keeps the view's owner (casaprumo_reporting) and grants; the new column comes last.
CREATE OR REPLACE VIEW reporting.v_partners WITH (security_barrier = true) AS
SELECT
  p.id AS partner_id,
  p.name AS partner,
  p.type::text AS type,
  ci.slug AS city,
  p.status::text AS status,
  p.contract_since,
  p.created_at,
  (SELECT count(*) FROM clients c WHERE c.partner_id = p.id AND c.deleted_at IS NULL)::integer AS clients,
  coalesce(o.orders, 0)::integer AS orders,
  coalesce(o.paid_orders, 0)::integer AS paid_orders,
  coalesce(o.revenue_cents, 0)::bigint AS revenue_cents,
  CASE WHEN app_scope_role() = 'owner' THEN p.commission_bp END AS commission_bp,
  CASE WHEN app_scope_role() = 'owner' THEN
    (SELECT coalesce(sum(pc.amount_cents), 0)
       FROM partner_commissions pc
      WHERE pc.partner_id = p.id AND pc.status = 'accrued')::bigint
  END AS commission_due_cents
FROM partners p
LEFT JOIN cities ci ON ci.id = p.city_id
LEFT JOIN LATERAL (
  SELECT
    count(*) AS orders,
    count(*) FILTER (WHERE od.status = 'paid') AS paid_orders,
    sum(od.final_amount_cents) FILTER (WHERE od.status = 'paid') AS revenue_cents
  FROM orders od
  JOIN clients c ON c.id = od.client_id
  WHERE c.partner_id = p.id AND od.deleted_at IS NULL
) o ON true
WHERE p.deleted_at IS NULL;
