-- B-41a-2: reporting views for the agents, part 2 (docs/BACKEND.md §11.1). Same rules as 0023:
-- ordinary views owned by casaprumo_reporting, so the tables' row-level security applies with the
-- requester's scope; each agent role reads only the views its role may (src/server/reporting/registry.ts).
-- No phone, e-mail, address, file key or signed link. Tables without row-level security (sprints,
-- objectives, key results, check-ins, price steps, inventory items, tools, files) are limited by the
-- grants alone.

-- Price step × São Paulo week: quotes sent, accepted, conversion, average ticket of the accepted ones.
CREATE VIEW reporting.v_price_test AS
SELECT
  ps.code::text AS price_step,
  date_trunc('week', q.sent_at AT TIME ZONE 'America/Sao_Paulo')::date AS week,
  count(*)::integer AS quotes_sent,
  count(*) FILTER (WHERE q.response = 'accepted')::integer AS accepted,
  round(100.0 * count(*) FILTER (WHERE q.response = 'accepted') / count(*))::integer AS conversion_percent,
  (avg(q.total_cents) FILTER (WHERE q.response = 'accepted'))::bigint AS avg_ticket_cents
FROM quotes q
JOIN price_steps ps ON ps.id = q.price_step_id
JOIN orders o ON o.id = q.order_id
WHERE q.sent_at IS NOT NULL AND q.deleted_at IS NULL AND o.deleted_at IS NULL
GROUP BY ps.code, date_trunc('week', q.sent_at AT TIME ZONE 'America/Sao_Paulo');
--> statement-breakpoint
-- Partner: type, city, status, clients and orders through the partner, paid revenue; the commission
-- rate (contract terms) only for the owner.
CREATE VIEW reporting.v_partners AS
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
  CASE WHEN app_scope_role() = 'owner' THEN p.commission_bp END AS commission_bp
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
--> statement-breakpoint
-- Key result of a sprint: objective, target, current value, score, confidence, last check-in.
-- Percents are kept in basis points (2500 = 25 %), money in centavos (unit says which).
CREATE VIEW reporting.v_okr_progress AS
SELECT
  kr.id AS kr_id,
  s.name AS sprint,
  s.starts_on,
  s.ends_on,
  ob.title_ru AS objective_ru,
  ob.title_pt AS objective_pt,
  kr.label_ru,
  kr.label_pt,
  kr.unit::text AS unit,
  kr.target_value,
  kr.current_value,
  kr.score_bp,
  kr.confidence,
  kr.metric_binding,
  c.last_checkin_at
FROM key_results kr
JOIN objectives ob ON ob.id = kr.objective_id
JOIN sprints s ON s.id = ob.sprint_id
LEFT JOIN LATERAL (SELECT max(created_at) AS last_checkin_at FROM checkins WHERE kr_id = kr.id) c ON true
WHERE kr.deleted_at IS NULL AND ob.deleted_at IS NULL;
--> statement-breakpoint
-- Task of the week: who, which key result, due, status, source (typed or a Planner draft).
CREATE VIEW reporting.v_tasks AS
SELECT
  t.id AS task_id,
  t.created_at,
  t.due_date,
  u.name AS assignee,
  u.role::text AS assignee_role,
  t.title_ru,
  t.title_pt,
  kr.label_ru AS kr_ru,
  t.status::text AS status,
  t.source::text AS source,
  t.done_at
FROM tasks t
JOIN users u ON u.id = t.assignee_id
LEFT JOIN key_results kr ON kr.id = t.kr_id
WHERE t.deleted_at IS NULL;
--> statement-breakpoint
-- Job slot: date, city, installer, order, planned minutes, started and finished.
CREATE VIEW reporting.v_schedule AS
SELECT
  j.id AS job_id,
  j.scheduled_at,
  (j.scheduled_at AT TIME ZONE 'America/Sao_Paulo')::date AS day,
  ci.slug AS city,
  u.name AS installer,
  o.number AS order_number,
  j.planned_minutes,
  j.started_at,
  j.finished_at
FROM jobs j
JOIN orders o ON o.id = j.order_id
JOIN users u ON u.id = j.installer_id
LEFT JOIN cities ci ON ci.id = o.city_id
WHERE j.deleted_at IS NULL AND o.deleted_at IS NULL;
--> statement-breakpoint
-- Installer × São Paulo month of the job: finished and started jobs, on time (started within 15
-- minutes of the slot), the paid orders of those jobs and their revenue and average ticket, warranty
-- cases and average review stars of those orders (an installer reads no review or case, so those
-- are empty for them).
CREATE VIEW reporting.v_worker_stats AS
WITH slots AS (
  SELECT
    j.installer_id,
    date_trunc('month', j.scheduled_at AT TIME ZONE 'America/Sao_Paulo')::date AS month,
    j.order_id,
    j.scheduled_at,
    j.started_at,
    j.finished_at
  FROM jobs j
  JOIN orders o ON o.id = j.order_id
  WHERE j.deleted_at IS NULL AND o.deleted_at IS NULL AND j.scheduled_at IS NOT NULL
)
SELECT
  s.installer_id,
  u.name AS installer,
  s.month,
  count(*) FILTER (WHERE s.finished_at IS NOT NULL)::integer AS jobs_done,
  count(*) FILTER (WHERE s.started_at IS NOT NULL)::integer AS jobs_started,
  count(*) FILTER (WHERE s.started_at <= s.scheduled_at + interval '15 minutes')::integer AS on_time,
  p.paid_orders::integer AS paid_orders,
  p.revenue_cents::bigint AS revenue_cents,
  (p.revenue_cents / nullif(p.paid_orders, 0))::bigint AS avg_ticket_cents,
  (SELECT count(*) FROM cases cs
     WHERE cs.type = 'warranty' AND cs.deleted_at IS NULL
       AND cs.order_id IN (SELECT s2.order_id FROM slots s2 WHERE s2.installer_id = s.installer_id AND s2.month = s.month)
  )::integer AS warranty_cases,
  (SELECT round(avg(r.rating), 1) FROM reviews r
     WHERE r.deleted_at IS NULL
       AND r.order_id IN (SELECT s2.order_id FROM slots s2 WHERE s2.installer_id = s.installer_id AND s2.month = s.month)
  ) AS avg_rating
FROM slots s
JOIN users u ON u.id = s.installer_id
CROSS JOIN LATERAL (
  SELECT count(*) AS paid_orders, coalesce(sum(o.final_amount_cents), 0) AS revenue_cents
  FROM orders o
  WHERE o.status = 'paid'
    AND o.id IN (SELECT s2.order_id FROM slots s2 WHERE s2.installer_id = s.installer_id AND s2.month = s.month)
) p
GROUP BY s.installer_id, u.name, s.month, p.paid_orders, p.revenue_cents;
--> statement-breakpoint
-- Service case: type, order, opened, SLA due, status, overdue now, resolved. No description text.
CREATE VIEW reporting.v_cases AS
SELECT
  cs.id AS case_id,
  cs.type::text AS type,
  o.number AS order_number,
  ci.slug AS city,
  cs.opened_at,
  cs.sla_due_at,
  cs.status::text AS status,
  (cs.status <> 'resolved' AND cs.sla_due_at < now()) AS overdue,
  cs.resolved_at
FROM cases cs
LEFT JOIN orders o ON o.id = cs.order_id
LEFT JOIN cities ci ON ci.id = o.city_id
WHERE cs.deleted_at IS NULL;
--> statement-breakpoint
-- Review: platform, stars, received, order; the author as the platform masks it.
CREATE VIEW reporting.v_reviews AS
SELECT
  r.id AS review_id,
  r.platform::text AS platform,
  r.rating,
  r.received_at,
  o.number AS order_number,
  ci.slug AS city,
  r.author_masked
FROM reviews r
LEFT JOIN orders o ON o.id = r.order_id
LEFT JOIN cities ci ON ci.id = o.city_id
WHERE r.deleted_at IS NULL;
--> statement-breakpoint
-- Prepared or sent wa.me message: kind, template, campaign, status; the client's name only when the
-- client consented to mailings (invariant 5). No text, link or phone.
CREATE VIEW reporting.v_broadcasts AS
SELECT
  m.id AS message_id,
  m.created_at,
  m.kind::text AS kind,
  t.code AS template,
  m.campaign,
  m.status::text AS status,
  m.opened_at,
  m.sent_marked_at,
  o.number AS order_number,
  CASE WHEN c.marketing_consent AND c.deleted_at IS NULL THEN c.name END AS client_name
FROM message_queue m
LEFT JOIN message_templates t ON t.id = m.template_id
LEFT JOIN orders o ON o.id = m.order_id
LEFT JOIN clients c ON c.id = m.client_id;
--> statement-breakpoint
-- Inventory item: unit, quantity on hand, minimum, below minimum, used on jobs (quantity, jobs,
-- installers), cost (owner and manager only). An installer's totals count only their own movements.
CREATE VIEW reporting.v_stock AS
SELECT
  i.id AS item_id,
  i.code,
  i.name_ru,
  i.name_pt,
  i.unit_ru,
  i.unit_pt,
  coalesce(m.on_hand, 0)::integer AS on_hand,
  i.min_qty,
  coalesce(m.on_hand, 0) < i.min_qty AS below_min,
  coalesce(m.used, 0)::integer AS used_on_jobs,
  coalesce(m.jobs, 0)::integer AS jobs,
  coalesce(m.installers, 0)::integer AS installers,
  CASE WHEN app_scope_role() IN ('owner', 'manager') THEN i.cost_cents END AS cost_cents,
  m.last_movement_at
FROM inventory_items i
LEFT JOIN LATERAL (
  SELECT
    sum(sm.qty) AS on_hand,
    -sum(sm.qty) FILTER (WHERE sm.reason = 'job_use') AS used,
    count(DISTINCT sm.job_id) FILTER (WHERE sm.reason = 'job_use') AS jobs,
    count(DISTINCT sm.user_id) FILTER (WHERE sm.reason = 'job_use') AS installers,
    max(sm.created_at) AS last_movement_at
  FROM stock_movements sm
  WHERE sm.item_id = i.id
) m ON true
WHERE i.deleted_at IS NULL;
--> statement-breakpoint
-- Tool handed out: tool, serial, holder, issued, returned.
CREATE VIEW reporting.v_tools AS
SELECT
  ta.id AS assignment_id,
  tl.name_ru AS tool_ru,
  tl.name_pt AS tool_pt,
  tl.serial,
  u.name AS holder,
  ta.issued_at,
  ta.returned_at
FROM tool_assignments ta
JOIN tools tl ON tl.id = ta.tool_id
JOIN users u ON u.id = ta.user_id;
--> statement-breakpoint
-- File metadata: what it belongs to, kind, type, size, EXIF stripped, when. No key or link.
CREATE VIEW reporting.v_files AS
SELECT
  f.id AS file_id,
  f.entity_type,
  f.entity_id,
  f.kind,
  f.mime,
  f.size_bytes,
  f.exif_stripped,
  f.created_at
FROM files f
WHERE f.deleted_at IS NULL;
--> statement-breakpoint
ALTER VIEW reporting.v_price_test OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_partners OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_okr_progress OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_tasks OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_schedule OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_worker_stats OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_cases OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_reviews OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_broadcasts OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_stock OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_tools OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_files OWNER TO casaprumo_reporting;
--> statement-breakpoint
REVOKE ALL ON reporting.v_price_test, reporting.v_partners, reporting.v_okr_progress, reporting.v_tasks,
  reporting.v_schedule, reporting.v_worker_stats, reporting.v_cases, reporting.v_reviews, reporting.v_broadcasts,
  reporting.v_stock, reporting.v_tools, reporting.v_files FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT ON reporting.v_price_test, reporting.v_partners, reporting.v_okr_progress, reporting.v_cases,
  reporting.v_reviews, reporting.v_broadcasts, reporting.v_files TO casaprumo_agent_owner, casaprumo_agent_manager;
--> statement-breakpoint
GRANT SELECT ON reporting.v_tasks TO casaprumo_agent_owner, casaprumo_agent_manager, casaprumo_agent_installer,
  casaprumo_agent_contractor, casaprumo_agent_accountant;
--> statement-breakpoint
GRANT SELECT ON reporting.v_schedule, reporting.v_stock, reporting.v_tools
  TO casaprumo_agent_owner, casaprumo_agent_manager, casaprumo_agent_installer;
--> statement-breakpoint
GRANT SELECT ON reporting.v_worker_stats TO casaprumo_agent_owner, casaprumo_agent_installer;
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
