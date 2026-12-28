-- C-24: the site's visits per day, read from Google Analytics by the job ga4_sync (docs/BACKEND.md
-- §20.1). Totals of a day only: no address, source text, device or visitor identifier.
CREATE TABLE "web_traffic_daily" (
	"date" date PRIMARY KEY NOT NULL,
	"sessions" integer NOT NULL,
	"whatsapp_clicks" integer,
	"ai_sessions" integer,
	"ai_whatsapp_clicks" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "web_traffic_daily_counts" CHECK (least("web_traffic_daily"."sessions", "web_traffic_daily"."whatsapp_clicks", "web_traffic_daily"."ai_sessions", "web_traffic_daily"."ai_whatsapp_clicks") >= 0),
	CONSTRAINT "web_traffic_daily_ai_part" CHECK ("web_traffic_daily"."ai_sessions" <= "web_traffic_daily"."sessions" and "web_traffic_daily"."ai_whatsapp_clicks" <= "web_traffic_daily"."whatsapp_clicks"),
	CONSTRAINT "web_traffic_daily_ai_known" CHECK (("web_traffic_daily"."ai_whatsapp_clicks" is null) = ("web_traffic_daily"."ai_sessions" is null or "web_traffic_daily"."whatsapp_clicks" is null))
);
--> statement-breakpoint
CREATE TABLE "web_traffic_sync" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"last_ok_at" timestamp with time zone,
	"covered_through" date,
	"left_out" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"error_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "web_traffic_sync_one_row" CHECK ("web_traffic_sync"."id" = 1),
	CONSTRAINT "web_traffic_sync_ok" CHECK (("web_traffic_sync"."last_ok_at" is null) = ("web_traffic_sync"."covered_through" is null)),
	CONSTRAINT "web_traffic_sync_error" CHECK (("web_traffic_sync"."error_code" is null) = ("web_traffic_sync"."error_at" is null)),
	CONSTRAINT "web_traffic_sync_left_out" CHECK ("web_traffic_sync"."left_out" >= 0)
);
--> statement-breakpoint
-- Written by the job alone, read by the owner and a manager on Marketing. Nobody deletes. Grants to
-- casaprumo_app come from the default privileges of 0002.
REVOKE DELETE ON web_traffic_daily, web_traffic_sync FROM casaprumo_app;
--> statement-breakpoint
ALTER TABLE web_traffic_daily ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY web_traffic_daily_read ON web_traffic_daily FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
CREATE POLICY web_traffic_daily_write ON web_traffic_daily FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (app_scope_in('system'));
--> statement-breakpoint
ALTER TABLE web_traffic_sync ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY web_traffic_sync_read ON web_traffic_sync FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
CREATE POLICY web_traffic_sync_write ON web_traffic_sync FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (app_scope_in('system'));
--> statement-breakpoint
-- The agents' view (docs/BACKEND.md §11.1), same rules as 0023. One row per day × source of the
-- visits, so every column adds up over days and sources: the assistants' part and the rest, or one
-- row with an empty source for a day whose part is not known. Empty presses are not known, never 0.
CREATE VIEW reporting.v_web_traffic_daily WITH (security_barrier = true) AS
SELECT date AS day, 'ai_assistants'::text AS source, ai_sessions AS sessions, ai_whatsapp_clicks AS whatsapp_clicks
FROM web_traffic_daily
WHERE ai_sessions IS NOT NULL
UNION ALL
SELECT
  date,
  CASE WHEN ai_sessions IS NOT NULL THEN 'other' END,
  sessions - coalesce(ai_sessions, 0),
  whatsapp_clicks - coalesce(ai_whatsapp_clicks, 0)
FROM web_traffic_daily;
--> statement-breakpoint
ALTER VIEW reporting.v_web_traffic_daily OWNER TO casaprumo_reporting;
--> statement-breakpoint
GRANT SELECT ON reporting.v_web_traffic_daily TO casaprumo_agent_owner, casaprumo_agent_manager;
