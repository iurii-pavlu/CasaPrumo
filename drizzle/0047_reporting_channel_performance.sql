-- C-07: what each channel and campaign brought and cost, day by day (docs/BACKEND.md §11.1, §20.1).
-- Same rules as 0023: an ordinary view owned by casaprumo_reporting, read with the requester's row
-- scope, granted per role as src/server/reporting/registry.ts says. The Metrics screen reads the same
-- view, so a CAC has one definition. No client name, phone or order number. Money in centavos.
--
-- One row per São Paulo day × channel (the lead sources) × campaign code × city. Every column adds
-- up over any period, channel or campaign. CAC and ROAS do not (an average of daily ratios is not
-- the period's ratio), so they are no columns: CAC = sum(spend_cents) / sum(paid),
-- ROAS = sum(revenue_cents) / sum(spend_cents); query_metrics has both.
--
-- * spend: ad_spend_daily, under the lead source its campaign stands for; NULL where none was
--   entered (not known, which is not R$ 0). City NULL: the campaign runs in every city.
-- * dialogs, leads, quotes, agreed: the funnel events (B-34a), one per lead or order and step.
-- * paid, revenue_cents: the orders paid now and their agreed amount, as `orders_paid` and `revenue`,
--   not the `paid` events: those are append-only, so an order whose payment was cancelled or given
--   back (S1) would count for ever.
-- * channel and campaign of an order: its lead's, both together; an order without a lead has its
--   client's. A referral of a client who once came by an ad is not counted to that ad's campaign.
-- * a code of a known campaign decides the channel, whatever source was chosen on the lead, so a
--   campaign's spend and its orders are always in one channel.
CREATE VIEW reporting.v_channel_performance WITH (security_barrier = true) AS
WITH steps AS (
  SELECT
    a.date AS day,
    NULL::text AS source,
    ca.code AS campaign_code,
    ca.city_id,
    a.spend_cents,
    NULL::funnel_stage AS stage,
    0 AS paid,
    0::bigint AS revenue_cents
  FROM ad_spend_daily a
  JOIN campaigns ca ON ca.id = a.campaign_id
  UNION ALL
  SELECT
    (e.ts AT TIME ZONE 'America/Sao_Paulo')::date,
    e.channel::text,
    CASE WHEN l.id IS NULL THEN e.campaign_code ELSE l.campaign_code END,
    e.city_id,
    NULL,
    e.stage,
    0,
    0
  FROM metric_events e
  LEFT JOIN leads l ON l.id = e.lead_id
  WHERE e.stage IN ('dialog_started', 'lead_qualified', 'quote_sent', 'quote_accepted')
  UNION ALL
  SELECT
    (o.paid_at AT TIME ZONE 'America/Sao_Paulo')::date,
    CASE WHEN l.id IS NULL THEN c.source ELSE l.source END::text,
    CASE WHEN l.id IS NULL THEN c.campaign_code ELSE l.campaign_code END,
    o.city_id,
    NULL,
    NULL,
    1,
    coalesce(o.final_amount_cents, 0)
  FROM orders o
  JOIN clients c ON c.id = o.client_id
  LEFT JOIN leads l ON l.id = o.lead_id
  WHERE o.status = 'paid' AND o.deleted_at IS NULL
)
SELECT
  s.day,
  CASE ca.channel WHEN 'meta' THEN 'ig_ads' ELSE coalesce(ca.channel::text, s.source) END AS channel,
  s.campaign_code,
  ci.slug AS city,
  sum(s.spend_cents)::bigint AS spend_cents,
  count(*) FILTER (WHERE s.stage = 'dialog_started')::integer AS dialogs,
  count(*) FILTER (WHERE s.stage = 'lead_qualified')::integer AS leads,
  count(*) FILTER (WHERE s.stage = 'quote_sent')::integer AS quotes,
  count(*) FILTER (WHERE s.stage = 'quote_accepted')::integer AS agreed,
  sum(s.paid)::integer AS paid,
  sum(s.revenue_cents)::bigint AS revenue_cents
FROM steps s
LEFT JOIN campaigns ca ON ca.code = s.campaign_code
LEFT JOIN cities ci ON ci.id = s.city_id
GROUP BY s.day, 2, s.campaign_code, ci.slug;
--> statement-breakpoint
ALTER VIEW reporting.v_channel_performance OWNER TO casaprumo_reporting;
--> statement-breakpoint
-- An ads contractor gets own campaigns with C-15, together with the tables' row policies.
GRANT SELECT ON reporting.v_channel_performance TO casaprumo_agent_owner, casaprumo_agent_manager;
