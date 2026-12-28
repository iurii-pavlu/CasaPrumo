-- C-15: an ads contractor reads own campaigns, their ad spend and what they brought, as sums only
-- (docs/BACKEND.md §3 invariant 6, §11.1; docs/adr/0011-row-level-security.md).
--
-- Own rows of `campaigns` and of `ad_spend_daily`. The write policies stay as they are (owner,
-- manager, server), so a contractor still changes nothing.
ALTER POLICY campaigns_read ON campaigns
  USING (app_scope_in('owner', 'manager', 'system')
    OR (app_scope_role() = 'contractor' AND contractor_id = app_scope_user()));
--> statement-breakpoint
ALTER POLICY ad_spend_daily_read ON ad_spend_daily
  USING (app_scope_in('owner', 'manager', 'system')
    OR (app_scope_role() = 'contractor' AND EXISTS (
      SELECT 1 FROM campaigns c WHERE c.id = ad_spend_daily.campaign_id AND c.contractor_id = app_scope_user())));
--> statement-breakpoint
-- The event stream names no person, but every event carries its campaign's code and a paid one its
-- amount, so a contractor could count another contractor's leads or the company's revenue there. It is
-- closed to contractors; for everyone else, a transaction that names nobody included, nothing
-- changes. The app role has no right to change or delete an event (migration 0008).
ALTER TABLE metric_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY metric_events_read ON metric_events FOR SELECT TO casaprumo_app
  USING (app_scope_role() IS DISTINCT FROM 'contractor');
--> statement-breakpoint
CREATE POLICY metric_events_insert ON metric_events FOR INSERT TO casaprumo_app
  WITH CHECK (app_scope_role() IS DISTINCT FROM 'contractor');
--> statement-breakpoint
-- Goals shows every role that opens it the company's funnel totals of the sprint: counts per step and
-- nothing else, so it reads them here and not from the stream.
CREATE FUNCTION app_funnel_counts(p_from timestamptz, p_until timestamptz)
RETURNS TABLE (stage funnel_stage, n integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT e.stage, count(*)::integer FROM metric_events e WHERE e.ts >= p_from AND e.ts < p_until GROUP BY e.stage
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_funnel_counts(timestamptz, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_funnel_counts(timestamptz, timestamptz) TO casaprumo_app;
--> statement-breakpoint
-- What the contractors' campaigns cost and brought, per day and campaign. A contractor reads no lead,
-- order or event, so the sums are made here for the campaigns the requester may see:
--   1. the campaigns are chosen under the requester's own scope: a contractor's own, or every
--      contractor's for the owner and the server; anyone else gets no row;
--   2. for one query the function reads v_channel_performance (0047) as the server, so the panel, Metrics
--      and the agents share one attribution and one CAC;
--   3. the requester's scope is put back before the function returns (an error undoes it too:
--      the setting is local to the transaction or savepoint that fails).
-- The caller chooses nothing: there is no argument to name another campaign or person. The scope is
-- changed in the body and not with a SET clause, which a migrating role that is no superuser may not
-- use for a setting of our own.
CREATE FUNCTION reporting.contractor_campaign_results()
RETURNS TABLE (
  day date,
  campaign_code text,
  spend_cents bigint,
  dialogs integer,
  leads integer,
  quotes integer,
  agreed integer,
  paid integer,
  revenue_cents bigint
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_role text := app_scope_role();
  v_codes text[];
BEGIN
  SELECT array_agg(c.code) INTO v_codes FROM campaigns c
  WHERE c.contractor_id IS NOT NULL
    AND (v_role IN ('owner', 'system') OR (v_role = 'contractor' AND c.contractor_id = app_scope_user()));
  IF v_codes IS NULL THEN
    RETURN;
  END IF;
  PERFORM set_config('casaprumo.scope_role', 'system', true);
  RETURN QUERY
    SELECT v.day, v.campaign_code, sum(v.spend_cents)::bigint, sum(v.dialogs)::integer, sum(v.leads)::integer,
      sum(v.quotes)::integer, sum(v.agreed)::integer, sum(v.paid)::integer, sum(v.revenue_cents)::bigint
    FROM reporting.v_channel_performance v
    WHERE v.campaign_code = ANY (v_codes)
    GROUP BY v.day, v.campaign_code;
  PERFORM set_config('casaprumo.scope_role', v_role, true);
END
$$;
--> statement-breakpoint
-- Not the tables' owner: row-level security applies to what the function reads.
ALTER FUNCTION reporting.contractor_campaign_results() OWNER TO casaprumo_reporting;
--> statement-breakpoint
REVOKE ALL ON FUNCTION reporting.contractor_campaign_results() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION reporting.contractor_campaign_results() TO casaprumo_agent_owner, casaprumo_agent_contractor;
--> statement-breakpoint
-- One row per contractor's campaign × São Paulo day with spend or a result. Every column adds up; CAC =
-- sum(spend_cents) / sum(paid), ROAS = sum(revenue_cents) / sum(spend_cents). `spend_cents` is NULL where
-- none was entered. The city is the campaign's (NULL: every city), not the client's. No client,
-- phone or order number.
CREATE VIEW reporting.v_contractor_stats WITH (security_barrier = true) AS
SELECT
  u.name AS contractor,
  r.day,
  c.code AS campaign_code,
  c.name AS campaign,
  c.channel::text AS channel,
  ci.slug AS city,
  c.active,
  r.spend_cents,
  r.dialogs,
  r.leads,
  r.quotes,
  r.agreed,
  r.paid,
  r.revenue_cents
FROM campaigns c
JOIN users u ON u.id = c.contractor_id
JOIN reporting.contractor_campaign_results() r ON r.campaign_code = c.code
LEFT JOIN cities ci ON ci.id = c.city_id;
--> statement-breakpoint
ALTER VIEW reporting.v_contractor_stats OWNER TO casaprumo_reporting;
--> statement-breakpoint
GRANT SELECT ON reporting.v_contractor_stats TO casaprumo_agent_owner, casaprumo_agent_contractor;
