-- C-04: what each campaign cost on each day, typed or imported from a CSV of Meta Ads Manager or
-- Google Ads. Marketing figures only, never a ledger row (docs/BACKEND.md §20.1). Grants to
-- casaprumo_app come from the default privileges of 0002.
CREATE TYPE "public"."ad_spend_source" AS ENUM('manual', 'csv');--> statement-breakpoint
CREATE TABLE "ad_spend_daily" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"date" date NOT NULL,
	"spend_cents" bigint NOT NULL,
	"impressions" integer,
	"clicks" integer,
	"conversations" integer,
	"source" "ad_spend_source" NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ad_spend_daily_spend" CHECK ("ad_spend_daily"."spend_cents" between 0 and 10000000),
	CONSTRAINT "ad_spend_daily_impressions" CHECK ("ad_spend_daily"."impressions" >= 0),
	CONSTRAINT "ad_spend_daily_clicks" CHECK ("ad_spend_daily"."clicks" >= 0),
	CONSTRAINT "ad_spend_daily_conversations" CHECK ("ad_spend_daily"."conversations" >= 0),
	CONSTRAINT "ad_spend_daily_version" CHECK ("ad_spend_daily"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "ad_csv_columns" (
	"channel" "campaign_channel" PRIMARY KEY NOT NULL,
	"columns" jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ad_spend_daily" ADD CONSTRAINT "ad_spend_daily_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_spend_daily" ADD CONSTRAINT "ad_spend_daily_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_csv_columns" ADD CONSTRAINT "ad_csv_columns_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ad_spend_daily_campaign_date_key" ON "ad_spend_daily" USING btree ("campaign_id","date");
--> statement-breakpoint
-- A day belongs to its campaign for good and is never deleted: a mistake is set to zero, with its
-- journal entry.
REVOKE UPDATE, DELETE ON ad_spend_daily FROM casaprumo_app;
--> statement-breakpoint
GRANT UPDATE (spend_cents, impressions, clicks, conversations, source, version, updated_by, updated_at)
  ON ad_spend_daily TO casaprumo_app;
--> statement-breakpoint
REVOKE DELETE ON ad_csv_columns FROM casaprumo_app;
--> statement-breakpoint
-- Read and written by the owner, a manager (the owner's decision, 27/12/2026) and the server, as
-- campaigns. An ads contractor reads own campaigns' days with C-15; until then none.
ALTER TABLE ad_spend_daily ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ad_spend_daily_read ON ad_spend_daily FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
CREATE POLICY ad_spend_daily_write ON ad_spend_daily FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
ALTER TABLE ad_csv_columns ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ad_csv_columns_read ON ad_csv_columns FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
CREATE POLICY ad_csv_columns_write ON ad_csv_columns FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
