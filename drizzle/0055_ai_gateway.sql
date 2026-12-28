CREATE TABLE "ai_routes" (
	"use_case" text PRIMARY KEY NOT NULL,
	"connection_id" uuid NOT NULL,
	"fallback_connection_id" uuid,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_routes_use_case" CHECK ("ai_routes"."use_case" in ('plannerReports', 'ownerChat', 'contractorChat', 'installerChat', 'installerFilter', 'worker')),
	CONSTRAINT "ai_routes_fallback" CHECK ("ai_routes"."fallback_connection_id" <> "ai_routes"."connection_id")
);
--> statement-breakpoint
CREATE TABLE "ai_usage_daily" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"date" date NOT NULL,
	"connection_id" uuid NOT NULL,
	"user_id" uuid,
	"model" text NOT NULL,
	"questions" integer DEFAULT 0 NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"tokens_in" bigint DEFAULT 0 NOT NULL,
	"tokens_out" bigint DEFAULT 0 NOT NULL,
	"cost_usd_micros" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "ai_usage_daily_key" UNIQUE NULLS NOT DISTINCT("date","connection_id","user_id","model"),
	CONSTRAINT "ai_usage_daily_counts" CHECK (least("ai_usage_daily"."questions", "ai_usage_daily"."calls", "ai_usage_daily"."tokens_in", "ai_usage_daily"."tokens_out", "ai_usage_daily"."cost_usd_micros") >= 0)
);
--> statement-breakpoint
ALTER TABLE "ai_connections" DROP CONSTRAINT "ai_connections_type";--> statement-breakpoint
ALTER TABLE "ai_connections" ADD COLUMN "provider" text;--> statement-breakpoint
ALTER TABLE "ai_connections" ADD COLUMN "cached_input_cents_per_mtok" integer;--> statement-breakpoint
ALTER TABLE "ai_connections" ADD COLUMN "daily_cap_usd_cents" integer;--> statement-breakpoint
ALTER TABLE "ai_connections" ADD COLUMN "last_test_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ai_connections" ADD COLUMN "last_test_latency_ms" integer;--> statement-breakpoint
ALTER TABLE "ai_connections" ADD COLUMN "last_test_error" text;--> statement-breakpoint
ALTER TABLE "ai_routes" ADD CONSTRAINT "ai_routes_connection_id_ai_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."ai_connections"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_routes" ADD CONSTRAINT "ai_routes_fallback_connection_id_ai_connections_id_fk" FOREIGN KEY ("fallback_connection_id") REFERENCES "public"."ai_connections"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_routes" ADD CONSTRAINT "ai_routes_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage_daily" ADD CONSTRAINT "ai_usage_daily_connection_id_ai_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."ai_connections"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage_daily" ADD CONSTRAINT "ai_usage_daily_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_connections" ADD CONSTRAINT "ai_connections_provider" CHECK (("ai_connections"."type" = 'openai_chat') = ("ai_connections"."provider" is not null) and ("ai_connections"."provider" is null or "ai_connections"."provider" in ('moonshot', 'deepseek')));--> statement-breakpoint
ALTER TABLE "ai_connections" ADD CONSTRAINT "ai_connections_daily_cap" CHECK (("ai_connections"."engine" is null) = ("ai_connections"."daily_cap_usd_cents" is not null) and ("ai_connections"."daily_cap_usd_cents" is null or "ai_connections"."daily_cap_usd_cents" between 1 and 10000));--> statement-breakpoint
ALTER TABLE "ai_connections" ADD CONSTRAINT "ai_connections_cached_price" CHECK ("ai_connections"."cached_input_cents_per_mtok" is null or "ai_connections"."cached_input_cents_per_mtok" between 0 and "ai_connections"."input_cents_per_mtok");--> statement-breakpoint
ALTER TABLE "ai_connections" ADD CONSTRAINT "ai_connections_type" CHECK ("ai_connections"."type" in ('openai_responses', 'perplexity_agent', 'anthropic_messages', 'openai_chat'));
--> statement-breakpoint
-- H-02: who sees and writes the routes and the spending (docs/adr/0011-row-level-security.md). Both are
-- the owner's; the spending is written by the server alone, since the daily cap is measured against it.
ALTER TABLE ai_routes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ai_routes_read ON ai_routes FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'system'));
--> statement-breakpoint
CREATE POLICY ai_routes_write ON ai_routes FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
ALTER TABLE ai_usage_daily ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ai_usage_daily_read ON ai_usage_daily FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'system'));
--> statement-breakpoint
CREATE POLICY ai_usage_daily_write ON ai_usage_daily FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (app_scope_in('system'));
--> statement-breakpoint
REVOKE DELETE ON ai_usage_daily FROM casaprumo_app;
--> statement-breakpoint
-- Day × person × connection × model: questions, calls, tokens, cost in millionths of a US dollar. No key
-- or test result. A person is empty for the server's own work.
CREATE VIEW reporting.v_ai_usage AS
SELECT
  d.date AS day,
  u.name AS person,
  c.name AS connection,
  d.model,
  d.questions,
  d.calls,
  d.tokens_in,
  d.tokens_out,
  d.cost_usd_micros
FROM ai_usage_daily d
JOIN ai_connections c ON c.id = d.connection_id
LEFT JOIN users u ON u.id = d.user_id;
--> statement-breakpoint
ALTER VIEW reporting.v_ai_usage OWNER TO casaprumo_reporting;
--> statement-breakpoint
ALTER VIEW reporting.v_ai_usage SET (security_barrier = true);
--> statement-breakpoint
REVOKE ALL ON reporting.v_ai_usage FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT ON reporting.v_ai_usage TO casaprumo_agent_owner;
