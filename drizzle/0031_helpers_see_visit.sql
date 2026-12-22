-- B1c (owner's decision of 22/12/2026): an installer who helps on an order sees its visit on the
-- phone, read-only: the day, the time and the address. Only the lead (the visit's own installer)
-- starts and finishes it and shows the Pix: the phone's steps are a server service that still
-- refuses anyone but the visit's installer (`lockOwnJob`, B-21a), and nothing here lets an
-- installer write a job. The helper's own row on `order_installers` is what the subquery reads
-- (its read policy shows an installer only their own rows), and orders and clients already show
-- an installer every order they are on (migration 0013).
DROP POLICY jobs_read ON jobs;
--> statement-breakpoint
CREATE POLICY jobs_read ON jobs FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND (
      installer_id = app_scope_user()
      OR EXISTS (SELECT 1 FROM order_installers oi WHERE oi.order_id = jobs.order_id AND oi.user_id = app_scope_user())
    )));
--> statement-breakpoint
-- The agents' views stay as before for an installer (#179 review): a helper's agent reads only the
-- helper's own visits in v_schedule (and so in the metric jobs_on_time_rate, which counts it) and
-- only the helper's own row in v_worker_stats, whatever row security now shows on `jobs`. Staff
-- (and the server) see every visit as before. CREATE OR REPLACE keeps the owner
-- (casaprumo_reporting) and the grants; the columns are unchanged.
CREATE OR REPLACE VIEW reporting.v_schedule WITH (security_barrier = true) AS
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
WHERE j.deleted_at IS NULL AND o.deleted_at IS NULL
  AND (app_scope_role() IS DISTINCT FROM 'installer' OR j.installer_id = app_scope_user());
--> statement-breakpoint
CREATE OR REPLACE VIEW reporting.v_worker_stats WITH (security_barrier = true) AS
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
    AND (app_scope_role() IS DISTINCT FROM 'installer' OR j.installer_id = app_scope_user())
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
