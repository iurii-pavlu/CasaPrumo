-- C-20: spend read from the ad platforms by the job ads_spend_sync (docs/BACKEND.md §20.1). A day it
-- wrote is `api`; the new value is not used in this file, because a transaction may not use a value
-- it added.
ALTER TYPE "public"."ad_spend_source" ADD VALUE 'api';--> statement-breakpoint
CREATE TABLE "ad_platform_campaigns" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"channel" "campaign_channel" NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"campaign_id" uuid,
	"recent_spend_cents" bigint NOT NULL,
	"last_spend_day" date,
	"last_seen_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ad_platform_campaigns_external_id" CHECK ("ad_platform_campaigns"."external_id" ~ '^[0-9]{1,30}$'),
	CONSTRAINT "ad_platform_campaigns_name" CHECK (char_length("ad_platform_campaigns"."name") <= 400),
	CONSTRAINT "ad_platform_campaigns_spend" CHECK ("ad_platform_campaigns"."recent_spend_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ad_platform_sync" (
	"channel" "campaign_channel" PRIMARY KEY NOT NULL,
	"last_ok_at" timestamp with time zone,
	"covered_through" date,
	"left_out" integer DEFAULT 0 NOT NULL,
	"gone_days" integer DEFAULT 0 NOT NULL,
	"missing_cents" bigint DEFAULT 0 NOT NULL,
	"missing_days" integer DEFAULT 0 NOT NULL,
	"extra_cents" bigint DEFAULT 0 NOT NULL,
	"extra_days" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"error_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ad_platform_sync_ok" CHECK (("ad_platform_sync"."last_ok_at" is null) = ("ad_platform_sync"."covered_through" is null)),
	CONSTRAINT "ad_platform_sync_error" CHECK (("ad_platform_sync"."error_code" is null) = ("ad_platform_sync"."error_at" is null)),
	CONSTRAINT "ad_platform_sync_counts" CHECK (least("ad_platform_sync"."left_out", "ad_platform_sync"."gone_days", "ad_platform_sync"."missing_cents", "ad_platform_sync"."missing_days", "ad_platform_sync"."extra_cents", "ad_platform_sync"."extra_days") >= 0)
);
--> statement-breakpoint
ALTER TABLE "ad_platform_campaigns" ADD CONSTRAINT "ad_platform_campaigns_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ad_platform_campaigns_external_key" ON "ad_platform_campaigns" USING btree ("channel","external_id");--> statement-breakpoint
CREATE INDEX "ad_platform_campaigns_campaign_idx" ON "ad_platform_campaigns" USING btree ("campaign_id");
--> statement-breakpoint
-- Written by the job alone, read by the owner and a manager on Marketing → «Кампании». Nobody
-- deletes: a link explains whose spend a day was. Grants to casaprumo_app come from the default
-- privileges of 0002.
REVOKE DELETE ON ad_platform_campaigns, ad_platform_sync FROM casaprumo_app;
--> statement-breakpoint
ALTER TABLE ad_platform_campaigns ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ad_platform_campaigns_read ON ad_platform_campaigns FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
CREATE POLICY ad_platform_campaigns_write ON ad_platform_campaigns FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (app_scope_in('system'));
--> statement-breakpoint
ALTER TABLE ad_platform_sync ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ad_platform_sync_read ON ad_platform_sync FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
CREATE POLICY ad_platform_sync_write ON ad_platform_sync FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (app_scope_in('system'));
