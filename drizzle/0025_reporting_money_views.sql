-- B-41b: the agents' money and owner-only views (docs/BACKEND.md §11.1). Same rules as 0023: ordinary
-- views owned by casaprumo_reporting, read with the requester's row scope (the money tables' row-level
-- security already limits them to the owner, the accountant and the server), granted per role as
-- src/server/reporting/registry.ts says. No payer document, transaction id, IP, free-text
-- description or journal diff. Money in centavos.

-- Payment: order, method, amount, status, paid, whether it is matched to an order; payer name as the
-- bank masks it.
CREATE VIEW reporting.v_payments AS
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
  p.payer_name_masked
FROM payments p
LEFT JOIN orders o ON o.id = p.order_id
LEFT JOIN cities ci ON ci.id = o.city_id;
--> statement-breakpoint
-- Pix not matched to an order: amount, paid, reason, resolved.
CREATE VIEW reporting.v_unmatched_payments AS
SELECT
  u.id AS unmatched_id,
  p.amount_cents,
  p.paid_at,
  (p.paid_at AT TIME ZONE 'America/Sao_Paulo')::date AS day,
  u.reason::text AS reason,
  u.resolved_at IS NOT NULL AS resolved,
  u.resolved_at,
  o.number AS order_number
FROM unmatched_payments u
JOIN payments p ON p.id = u.payment_id
LEFT JOIN orders o ON o.id = p.order_id;
--> statement-breakpoint
-- Ledger expense: category, amount, date, method, linked order and city. No description text.
CREATE VIEW reporting.v_expenses AS
SELECT
  l.id AS entry_id,
  l.date,
  l.category::text AS category,
  l.amount_cents,
  l.method::text AS method,
  o.number AS order_number,
  ci.slug AS city
FROM ledger_entries l
LEFT JOIN orders o ON o.id = l.order_id
LEFT JOIN cities ci ON ci.id = coalesce(l.city_id, o.city_id)
WHERE l.type = 'expense' AND l.deleted_at IS NULL;
--> statement-breakpoint
-- Month × city on a cash basis (the ledger, as Finance counts it): income, expenses, investments,
-- profit, expenses by category; and the gross margin of the orders paid that month (order margins,
-- B-19b). `city` is empty for entries of the whole company.
CREATE VIEW reporting.v_pnl AS
WITH ledger AS (
  SELECT
    date_trunc('month', l.date)::date AS month,
    coalesce(ci.slug, '') AS city,
    l.type,
    l.category::text AS category,
    l.amount_cents
  FROM ledger_entries l
  LEFT JOIN orders o ON o.id = l.order_id
  LEFT JOIN cities ci ON ci.id = coalesce(l.city_id, o.city_id)
  WHERE l.deleted_at IS NULL
),
margins AS (
  SELECT
    date_trunc('month', m.paid_at AT TIME ZONE 'America/Sao_Paulo')::date AS month,
    coalesce(ci.slug, '') AS city,
    sum(m.revenue_cents) AS margin_revenue_cents,
    sum(m.margin_cents) AS gross_margin_cents,
    count(*) AS margin_orders
  FROM order_margins m
  JOIN orders o ON o.id = m.order_id
  LEFT JOIN cities ci ON ci.id = o.city_id
  WHERE o.deleted_at IS NULL
  GROUP BY 1, 2
),
months AS (
  SELECT month, city FROM ledger
  UNION
  SELECT month, city FROM margins
)
SELECT
  k.month,
  k.city,
  coalesce(sum(l.amount_cents) FILTER (WHERE l.type = 'income'), 0)::bigint AS income_cents,
  coalesce(sum(l.amount_cents) FILTER (WHERE l.type = 'expense'), 0)::bigint AS expense_cents,
  coalesce(sum(l.amount_cents) FILTER (WHERE l.type = 'investment'), 0)::bigint AS investment_cents,
  (coalesce(sum(l.amount_cents) FILTER (WHERE l.type = 'income'), 0)
    - coalesce(sum(l.amount_cents) FILTER (WHERE l.type = 'expense'), 0))::bigint AS profit_cents,
  coalesce(
    (SELECT jsonb_object_agg(c.category, c.cents) FROM (
       SELECT l2.category, sum(l2.amount_cents) AS cents FROM ledger l2
       WHERE l2.month = k.month AND l2.city = k.city AND l2.type = 'expense'
       GROUP BY l2.category
     ) c),
    '{}'::jsonb
  ) AS expenses_by_category,
  coalesce(max(mg.margin_revenue_cents), 0)::bigint AS margin_revenue_cents,
  coalesce(max(mg.gross_margin_cents), 0)::bigint AS gross_margin_cents,
  coalesce(max(mg.margin_orders), 0)::integer AS margin_orders
FROM months k
LEFT JOIN ledger l ON l.month = k.month AND l.city = k.city
LEFT JOIN margins mg ON mg.month = k.month AND mg.city = k.city
GROUP BY k.month, k.city;
--> statement-breakpoint
-- Payout: person, role, pay model in force at the period's end, period, due, amount, status, paid.
CREATE VIEW reporting.v_payroll AS
SELECT
  py.id AS payout_id,
  u.name AS person,
  u.role::text AS role,
  pm.type::text AS pay_model,
  py.period_start,
  py.period_end,
  py.due_on,
  py.amount_cents,
  py.status::text AS status,
  py.paid_at,
  py.method::text AS method
FROM payouts py
JOIN users u ON u.id = py.user_id
LEFT JOIN LATERAL (
  SELECT type FROM pay_models
  WHERE user_id = py.user_id AND effective_from <= py.period_end
  ORDER BY effective_from DESC, created_at DESC LIMIT 1
) pm ON true;
--> statement-breakpoint
-- Journal entry: time, who (role and kind), section, action, entity, readable summary, result. No diff,
-- IP, browser or hashes.
CREATE VIEW reporting.v_audit AS
SELECT
  a.seq,
  a.occurred_at,
  (a.occurred_at AT TIME ZONE 'America/Sao_Paulo')::date AS day,
  a.actor_type::text AS actor_type,
  a.actor_role::text AS actor_role,
  a.section::text AS section,
  a.action,
  a.entity_type,
  a.channel::text AS channel,
  a.summary_ru,
  a.result::text AS result,
  a.error_code
FROM audit_events a;
--> statement-breakpoint
-- Backup run or restore test: kind, started, finished, duration, size, result. No location or error text.
CREATE VIEW reporting.v_backups AS
SELECT
  b.id AS run_id,
  b.kind::text AS kind,
  b.started_at,
  b.finished_at,
  extract(epoch FROM b.finished_at - b.started_at)::integer AS duration_seconds,
  b.size_bytes,
  b.status::text AS status
FROM backup_runs b;
--> statement-breakpoint
ALTER VIEW reporting.v_payments OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_unmatched_payments OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_expenses OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_pnl OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_payroll OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_audit OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_backups OWNER TO casaprumo_reporting;
--> statement-breakpoint
REVOKE ALL ON reporting.v_payments, reporting.v_unmatched_payments, reporting.v_expenses, reporting.v_pnl,
  reporting.v_payroll, reporting.v_audit, reporting.v_backups FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT ON reporting.v_payments, reporting.v_unmatched_payments, reporting.v_expenses
  TO casaprumo_agent_owner, casaprumo_agent_accountant;
--> statement-breakpoint
GRANT SELECT ON reporting.v_pnl, reporting.v_payroll, reporting.v_audit, reporting.v_backups
  TO casaprumo_agent_owner;
--> statement-breakpoint
-- Every view is a security barrier (as in 0023).
DO $$
DECLARE
  v record;
BEGIN
  FOR v IN SELECT viewname FROM pg_views WHERE schemaname = 'reporting' LOOP
    EXECUTE format('ALTER VIEW reporting.%I SET (security_barrier = true)', v.viewname);
  END LOOP;
END
$$;
