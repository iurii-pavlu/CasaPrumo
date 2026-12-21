-- B-41a-1: reporting views for the agents, part 1 (docs/BACKEND.md §11.1).
--
-- The agents read the business only through views in the `reporting` schema. A query of an agent
-- (`runSqlReadonly`, src/server/reporting/run-sql.ts) runs in a read-only transaction under the
-- requester's row scope (casaprumo.scope_role / scope_user, migration 0013) and as one of the
-- roles casaprumo_agent_<role>, which may USE the schema `reporting` and SELECT the views its role
-- may read (src/server/reporting/registry.ts) and nothing else: no table, no other schema.
--
-- The views belong to casaprumo_reporting, a group role without login that is a member of
-- casaprumo_app. They are ordinary (not security_invoker) views, so the agent role needs no right
-- on the tables behind them; the tables are read with the rights of casaprumo_reporting, which is
-- not their owner, so their row-level security policies (TO casaprumo_app) apply with the
-- requester's scope. A requester sees in a view only the rows the screens would show them.
--
-- The scope lives in two settings, so an agent query must not be able to change them:
-- set_config() is taken from PUBLIC and given to casaprumo_app only, and so are the advisory lock
-- functions and pg_notify(). Where the migrating role may not do that (a managed database whose
-- owner is not a superuser), the REVOKE only warns and runSqlReadonly refuses to run (it checks
-- that the agent roles can call none of them). Every view is a security barrier.

DO $$
DECLARE
  r text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'casaprumo_reporting') THEN
    CREATE ROLE casaprumo_reporting NOLOGIN;
  END IF;
  FOREACH r IN ARRAY ARRAY['owner', 'manager', 'installer', 'contractor', 'accountant'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'casaprumo_agent_' || r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', 'casaprumo_agent_' || r);
    END IF;
    -- The app's login (a member of casaprumo_app) may SET ROLE to the agent roles.
    EXECUTE format('GRANT %I TO casaprumo_app', 'casaprumo_agent_' || r);
  END LOOP;
END
$$;
--> statement-breakpoint
GRANT casaprumo_app TO casaprumo_reporting;
--> statement-breakpoint
-- The migrating role creates the views and hands them to casaprumo_reporting.
GRANT casaprumo_reporting TO CURRENT_USER;
--> statement-breakpoint
CREATE SCHEMA IF NOT EXISTS reporting;
--> statement-breakpoint
REVOKE ALL ON SCHEMA reporting FROM PUBLIC;
--> statement-breakpoint
-- A view's owner must be allowed to create in its schema.
GRANT USAGE, CREATE ON SCHEMA reporting TO casaprumo_reporting;
--> statement-breakpoint
GRANT USAGE ON SCHEMA reporting TO casaprumo_agent_owner, casaprumo_agent_manager, casaprumo_agent_installer,
  casaprumo_agent_contractor, casaprumo_agent_accountant;
--> statement-breakpoint
-- Functions an agent query must not call, taken from PUBLIC and given to casaprumo_app only:
-- set_config() would change the query's own scope; an advisory lock (a session-level one outlives
-- the transaction on the pooled connection) would hold the journal's or the ledger's lock and stall
-- every audited write; pg_notify() would wake the app's listeners.
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure FROM pg_proc p
    WHERE p.pronamespace = 'pg_catalog'::regnamespace
      AND p.proname IN ('set_config', 'pg_notify', 'pg_advisory_lock', 'pg_advisory_lock_shared',
        'pg_try_advisory_lock', 'pg_try_advisory_lock_shared', 'pg_advisory_xact_lock',
        'pg_advisory_xact_lock_shared', 'pg_try_advisory_xact_lock', 'pg_try_advisory_xact_lock_shared')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO casaprumo_app', f);
  END LOOP;
END
$$;
--> statement-breakpoint
-- Lead: when it came, from where, its city and status, and how long until the first quote was sent.
CREATE VIEW reporting.v_leads AS
SELECT
  l.id AS lead_id,
  l.first_message_at,
  (l.first_message_at AT TIME ZONE 'America/Sao_Paulo')::date AS day,
  l.source::text AS source,
  c.channel::text AS channel,
  l.campaign_code,
  ci.slug AS city,
  l.status::text AS status,
  o.number AS order_number,
  q.first_sent_at AS first_quote_sent_at,
  (extract(epoch FROM q.first_sent_at - l.first_message_at) / 60)::integer AS minutes_to_first_quote
FROM leads l
JOIN clients c ON c.id = l.client_id
LEFT JOIN LATERAL (
  SELECT id, number, city_id FROM orders WHERE lead_id = l.id AND deleted_at IS NULL ORDER BY created_at LIMIT 1
) o ON true
LEFT JOIN cities ci ON ci.id = coalesce(o.city_id, c.city_id)
LEFT JOIN LATERAL (
  SELECT min(sent_at) AS first_sent_at FROM quotes WHERE order_id = o.id AND deleted_at IS NULL
) q ON true
WHERE l.deleted_at IS NULL;
--> statement-breakpoint
-- Follow-up of a sent quote: kind, when it is due, what happened, and whether the client answered.
CREATE VIEW reporting.v_follow_ups AS
SELECT
  f.id AS follow_up_id,
  o.number AS order_number,
  ci.slug AS city,
  f.kind::text AS kind,
  f.due_at,
  (f.due_at AT TIME ZONE 'America/Sao_Paulo')::date AS day,
  f.status::text AS status,
  f.sent_marked_at,
  f.cancelled_at,
  q.response IS NOT NULL AS answered
FROM follow_ups f
JOIN quotes q ON q.id = f.quote_id
JOIN orders o ON o.id = q.order_id
LEFT JOIN cities ci ON ci.id = o.city_id
WHERE o.deleted_at IS NULL;
--> statement-breakpoint
-- Client, without contact data: city, channel, source, partner, orders and paid revenue.
CREATE VIEW reporting.v_clients_agg AS
SELECT
  c.id AS client_id,
  c.created_at,
  ci.slug AS city,
  c.channel::text AS channel,
  c.source::text AS source,
  p.name AS partner,
  count(o.id)::integer AS orders,
  count(o.id) FILTER (WHERE o.status = 'paid')::integer AS paid_orders,
  coalesce(sum(o.final_amount_cents) FILTER (WHERE o.status = 'paid'), 0)::bigint AS revenue_cents,
  max(o.created_at) AS last_order_at,
  c.marketing_consent
FROM clients c
LEFT JOIN cities ci ON ci.id = c.city_id
LEFT JOIN partners p ON p.id = c.partner_id
LEFT JOIN orders o ON o.client_id = c.id AND o.deleted_at IS NULL
WHERE c.deleted_at IS NULL
GROUP BY c.id, ci.slug, p.name;
--> statement-breakpoint
-- Order: city, status, the services of its latest quote, dates, amount, money confirmed, payment
-- and review status, installers. No client name, address or task text.
CREATE VIEW reporting.v_orders AS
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
  SELECT sum(amount_cents) AS confirmed_cents FROM payments WHERE order_id = o.id AND status = 'confirmed'
) pay ON true
LEFT JOIN LATERAL (
  SELECT array_agg(u.name ORDER BY u.name) AS installers
  FROM order_installers oi
  JOIN users u ON u.id = oi.user_id
  WHERE oi.order_id = o.id
) i ON true
WHERE o.deleted_at IS NULL;
--> statement-breakpoint
-- Quote with its items: price step, money, when it was sent, the client's answer.
CREATE VIEW reporting.v_quotes AS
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
  coalesce(it.items, '[]'::jsonb) AS items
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
--> statement-breakpoint
ALTER VIEW reporting.v_leads OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_follow_ups OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_clients_agg OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_orders OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_quotes OWNER TO casaprumo_reporting;
--> statement-breakpoint
-- Who reads what (the registry in src/server/reporting/registry.ts says the same; a test compares).
REVOKE ALL ON ALL TABLES IN SCHEMA reporting FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT ON reporting.v_leads, reporting.v_follow_ups, reporting.v_clients_agg, reporting.v_quotes
  TO casaprumo_agent_owner, casaprumo_agent_manager;
--> statement-breakpoint
GRANT SELECT ON reporting.v_orders TO casaprumo_agent_owner, casaprumo_agent_manager, casaprumo_agent_installer;
--> statement-breakpoint
-- A condition of the agent's query is never evaluated on rows the view itself leaves out.
DO $$
DECLARE
  v record;
BEGIN
  FOR v IN SELECT viewname FROM pg_views WHERE schemaname = 'reporting' LOOP
    EXECUTE format('ALTER VIEW reporting.%I SET (security_barrier = true)', v.viewname);
  END LOOP;
END
$$;
