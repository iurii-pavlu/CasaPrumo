CREATE TABLE "ai_connections" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"engine" "ai_engine",
	"model" text NOT NULL,
	"key_enc" text,
	"key_last4" text,
	"input_cents_per_mtok" integer NOT NULL,
	"output_cents_per_mtok" integer NOT NULL,
	"search_cents_per_k" integer NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_connections_type" CHECK ("ai_connections"."type" in ('openai_responses', 'perplexity_agent', 'anthropic_messages')),
	CONSTRAINT "ai_connections_engine" CHECK ("ai_connections"."engine" is null or ("ai_connections"."engine"::text, "ai_connections"."type") in (('chatgpt', 'openai_responses'), ('perplexity', 'perplexity_agent'), ('claude', 'anthropic_messages'))),
	CONSTRAINT "ai_connections_key" CHECK (("ai_connections"."key_enc" is null) = ("ai_connections"."key_last4" is null) and ("ai_connections"."key_enc" is null or ("ai_connections"."key_enc" like 'v1:%' and char_length("ai_connections"."key_last4") = 4))),
	CONSTRAINT "ai_connections_enabled" CHECK (not "ai_connections"."enabled" or "ai_connections"."key_enc" is not null),
	CONSTRAINT "ai_connections_prices" CHECK (least("ai_connections"."input_cents_per_mtok", "ai_connections"."output_cents_per_mtok", "ai_connections"."search_cents_per_k") >= 0)
);
--> statement-breakpoint
CREATE TABLE "ai_visibility_weeks" (
	"week_start" date PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"stop_reason" text,
	"engines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cost_usd_micros" bigint DEFAULT 0 NOT NULL,
	"cap_usd_micros" bigint NOT NULL,
	"alerted" text[] DEFAULT '{}'::text[] NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "ai_visibility_weeks_monday" CHECK (extract(isodow from "ai_visibility_weeks"."week_start") = 1),
	CONSTRAINT "ai_visibility_weeks_status" CHECK ("ai_visibility_weeks"."status" in ('running', 'complete', 'incomplete')),
	CONSTRAINT "ai_visibility_weeks_stop" CHECK ("ai_visibility_weeks"."stop_reason" is null or ("ai_visibility_weeks"."status" = 'incomplete' and "ai_visibility_weeks"."stop_reason" in ('cost_cap', 'cost_unexpected'))),
	CONSTRAINT "ai_visibility_weeks_finished" CHECK (("ai_visibility_weeks"."status" = 'running') = ("ai_visibility_weeks"."finished_at" is null)),
	CONSTRAINT "ai_visibility_weeks_cost" CHECK (least("ai_visibility_weeks"."cost_usd_micros", "ai_visibility_weeks"."cap_usd_micros") >= 0)
);
--> statement-breakpoint
ALTER TABLE "ai_visibility_runs" ALTER COLUMN "checked_by" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_visibility_runs" ADD COLUMN "week_start" date;--> statement-breakpoint
ALTER TABLE "ai_visibility_runs" ADD COLUMN "model" text;--> statement-breakpoint
ALTER TABLE "ai_visibility_runs" ADD COLUMN "cited_urls" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_visibility_runs" ADD COLUMN "input_tokens" integer;--> statement-breakpoint
ALTER TABLE "ai_visibility_runs" ADD COLUMN "output_tokens" integer;--> statement-breakpoint
ALTER TABLE "ai_visibility_runs" ADD COLUMN "searches" smallint;--> statement-breakpoint
ALTER TABLE "ai_visibility_runs" ADD COLUMN "cost_usd_micros" bigint;--> statement-breakpoint
ALTER TABLE "ai_connections" ADD CONSTRAINT "ai_connections_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_connections_engine_key" ON "ai_connections" USING btree ("engine");--> statement-breakpoint
ALTER TABLE "ai_visibility_runs" ADD CONSTRAINT "ai_visibility_runs_week_start_ai_visibility_weeks_week_start_fk" FOREIGN KEY ("week_start") REFERENCES "public"."ai_visibility_weeks"("week_start") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_visibility_runs_week_key" ON "ai_visibility_runs" USING btree ("week_start","engine","prompt_id");--> statement-breakpoint
ALTER TABLE "ai_visibility_runs" ADD CONSTRAINT "ai_visibility_runs_source" CHECK (("ai_visibility_runs"."week_start" is null) = ("ai_visibility_runs"."checked_by" is not null));--> statement-breakpoint
ALTER TABLE "ai_visibility_runs" ADD CONSTRAINT "ai_visibility_runs_automatic" CHECK (("ai_visibility_runs"."week_start" is null) = ("ai_visibility_runs"."model" is null) and ("ai_visibility_runs"."week_start" is null) = ("ai_visibility_runs"."cost_usd_micros" is null) and ("ai_visibility_runs"."week_start" is null or "ai_visibility_runs"."engine" <> 'gemini'));--> statement-breakpoint
ALTER TABLE "ai_visibility_runs" ADD CONSTRAINT "ai_visibility_runs_cited" CHECK (cardinality("ai_visibility_runs"."cited_urls") <= 10);--> statement-breakpoint
ALTER TABLE "ai_visibility_runs" ADD CONSTRAINT "ai_visibility_runs_usage" CHECK (least("ai_visibility_runs"."input_tokens", "ai_visibility_runs"."output_tokens", "ai_visibility_runs"."searches", "ai_visibility_runs"."cost_usd_micros") >= 0);
--> statement-breakpoint
-- C-25: who sees and writes the weekly check (docs/adr/0011-row-level-security.md). The connections
-- hold encrypted keys: the owner and the server only. A week's check is written by the server alone
-- and read like the answers. Grants to casaprumo_app come from the default privileges of 0002, less
-- what is taken away below.
ALTER TABLE ai_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ai_connections_read ON ai_connections FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'system'));
--> statement-breakpoint
CREATE POLICY ai_connections_write ON ai_connections FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
REVOKE DELETE ON ai_connections FROM casaprumo_app;
--> statement-breakpoint
ALTER TABLE ai_visibility_weeks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ai_visibility_weeks_read ON ai_visibility_weeks FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
CREATE POLICY ai_visibility_weeks_write ON ai_visibility_weeks FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (app_scope_in('system'));
--> statement-breakpoint
REVOKE DELETE ON ai_visibility_weeks FROM casaprumo_app;
--> statement-breakpoint
-- An answer of the weekly check comes from the server only: a person cannot record one as such.
CREATE POLICY ai_visibility_runs_automatic ON ai_visibility_runs AS RESTRICTIVE FOR INSERT TO casaprumo_app
  WITH CHECK (week_start IS NULL OR app_scope_in('system'));
