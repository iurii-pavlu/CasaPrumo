-- C-01: ad campaigns (docs/UTM.md). `code` is the text in the brackets of the wa.me message, the
-- same as leads.campaign_code; grants to casaprumo_app come from the default privileges of 0002.
CREATE TYPE "public"."campaign_channel" AS ENUM('meta', 'google_ads', 'google_maps', 'other');--> statement-breakpoint
CREATE TABLE "campaigns" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"channel" "campaign_channel" NOT NULL,
	"city_id" uuid,
	"contractor_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"closed_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "campaigns_code_format" CHECK ("campaigns"."code" ~ '^[A-Z]{2,5}[0-9]{0,3}$'),
	CONSTRAINT "campaigns_name_length" CHECK (char_length("campaigns"."name") between 1 and 80),
	CONSTRAINT "campaigns_closed" CHECK ("campaigns"."active" = ("campaigns"."closed_at" is null))
);
--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_city_id_cities_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."cities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_contractor_id_users_id_fk" FOREIGN KEY ("contractor_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "campaigns_code_key" ON "campaigns" USING btree ("code");--> statement-breakpoint
CREATE INDEX "campaigns_contractor_idx" ON "campaigns" USING btree ("contractor_id");
--> statement-breakpoint
-- Leads are tied to a campaign by its code, so the app can neither delete a campaign nor change
-- the code it was created with.
REVOKE UPDATE, DELETE ON campaigns FROM casaprumo_app;
--> statement-breakpoint
GRANT UPDATE (name, city_id, contractor_id, active, closed_at, updated_at) ON campaigns TO casaprumo_app;
--> statement-breakpoint
-- Read and written by the owner, a manager and the server. An ads contractor gets own campaigns
-- with C-15 (docs/BACKEND.md §1 invariant 6); until then the table shows them nothing.
ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY campaigns_read ON campaigns FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
CREATE POLICY campaigns_write ON campaigns FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- The manager creates and closes campaigns (the owner's decision, 27/12/2026): Marketing gets
-- «edit» in the default matrix (src/lib/permissions.ts). A manager whose view of Marketing the
-- owner took away stays without it.
UPDATE role_permissions SET can_edit = true WHERE role = 'manager' AND module = 'marketing' AND can_view;
