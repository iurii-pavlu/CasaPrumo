CREATE TYPE "public"."access_status" AS ENUM('cleared', 'pending', 'house');--> statement-breakpoint
CREATE TYPE "public"."client_channel" AS ENUM('B2C', 'B2B');--> statement-breakpoint
CREATE TYPE "public"."consent_source" AS ENUM('whatsapp', 'leadForm', 'afterJob');--> statement-breakpoint
CREATE TYPE "public"."lead_source" AS ENUM('ig_ads', 'google_ads', 'google_maps', 'instagram_dm', 'site', 'referral', 'partner', 'ai_assistant', 'other');--> statement-breakpoint
CREATE TYPE "public"."lead_status" AS ENUM('open', 'converted', 'lost', 'duplicate');--> statement-breakpoint
CREATE TYPE "public"."nfse_status" AS ENUM('not_issued', 'issued', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('new_lead', 'quote_sent', 'visit_scheduled', 'job_scheduled', 'awaiting_payment', 'partially_paid', 'paid', 'lost');--> statement-breakpoint
CREATE TYPE "public"."partner_status" AS ENUM('active', 'prospect', 'paused');--> statement-breakpoint
CREATE TYPE "public"."partner_type" AS ENUM('designer', 'architect', 'curtainShop', 'store', 'factory');--> statement-breakpoint
CREATE TYPE "public"."payment_method" AS ENUM('pix', 'cash', 'card', 'transfer');--> statement-breakpoint
CREATE TYPE "public"."price_step_code" AS ENUM('base', 'plus20', 'plus40', 'plus60', 'b2b');--> statement-breakpoint
CREATE TYPE "public"."quote_response" AS ENUM('accepted', 'refused');--> statement-breakpoint
CREATE TYPE "public"."refusal_reason" AS ENUM('too_expensive', 'chose_another', 'postponed', 'timing', 'not_our_profile', 'no_reply');--> statement-breakpoint
CREATE TYPE "public"."review_status" AS ENUM('not_yet', 'sent', 'received');--> statement-breakpoint
CREATE TYPE "public"."service_unit" AS ENUM('piece', 'meter', 'point', 'job');--> statement-breakpoint
CREATE TABLE "clients" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"name" text NOT NULL,
	"phone_e164" text NOT NULL,
	"city_id" uuid NOT NULL,
	"district" text,
	"condo" text,
	"address" text,
	"access_status" "access_status",
	"source" "lead_source" DEFAULT 'other' NOT NULL,
	"source_detail" text,
	"campaign_code" text,
	"channel" "client_channel" DEFAULT 'B2C' NOT NULL,
	"partner_id" uuid,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"birth_date" date,
	"marketing_consent" boolean DEFAULT false NOT NULL,
	"consent_at" timestamp with time zone,
	"consent_source" "consent_source",
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "clients_phone_e164_format" CHECK ("clients"."phone_e164" ~ '^\+[1-9][0-9]{7,14}$'),
	CONSTRAINT "clients_campaign_code_format" CHECK ("clients"."campaign_code" is null or "clients"."campaign_code" ~ '^[A-Z0-9]{2,12}$'),
	CONSTRAINT "clients_consent_recorded" CHECK ("clients"."marketing_consent" = ("clients"."consent_at" is not null and "clients"."consent_source" is not null)),
	CONSTRAINT "clients_source_detail" CHECK ("clients"."source_detail" is null or "clients"."source" = 'ai_assistant')
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"client_id" uuid NOT NULL,
	"source" "lead_source" NOT NULL,
	"campaign_code" text,
	"utm" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"first_message_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" "lead_status" DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "leads_campaign_code_format" CHECK ("leads"."campaign_code" is null or "leads"."campaign_code" ~ '^[A-Z0-9]{2,12}$'),
	CONSTRAINT "leads_utm_object" CHECK (jsonb_typeof("leads"."utm") = 'object')
);
--> statement-breakpoint
CREATE TABLE "partners" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"name" text NOT NULL,
	"type" "partner_type" NOT NULL,
	"status" "partner_status" DEFAULT 'prospect' NOT NULL,
	"city_id" uuid,
	"contact_name" text,
	"phone_e164" text,
	"commission_bp" integer DEFAULT 0 NOT NULL,
	"b2b_prices" boolean DEFAULT false NOT NULL,
	"contract_since" date,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "partners_commission_bp_range" CHECK ("partners"."commission_bp" between 0 and 10000),
	CONSTRAINT "partners_phone_e164_format" CHECK ("partners"."phone_e164" is null or "partners"."phone_e164" ~ '^\+[1-9][0-9]{7,14}$')
);
--> statement-breakpoint
CREATE TABLE "price_steps" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"code" "price_step_code" NOT NULL,
	"name" text NOT NULL,
	"multiplier_bp" integer NOT NULL,
	"active_from" timestamp with time zone NOT NULL,
	"active_to" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_steps_multiplier" CHECK ("price_steps"."multiplier_bp" between 1 and 100000),
	CONSTRAINT "price_steps_period" CHECK ("price_steps"."active_to" is null or "price_steps"."active_to" > "price_steps"."active_from")
);
--> statement-breakpoint
CREATE TABLE "quote_items" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"quote_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"service_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"unit_price_cents" bigint NOT NULL,
	"modifiers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"note" text,
	"pt_phrase" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_items_position" CHECK ("quote_items"."position" >= 0),
	CONSTRAINT "quote_items_qty" CHECK ("quote_items"."qty" > 0),
	CONSTRAINT "quote_items_unit_price" CHECK ("quote_items"."unit_price_cents" >= 0),
	CONSTRAINT "quote_items_modifiers_object" CHECK (jsonb_typeof("quote_items"."modifiers") = 'object')
);
--> statement-breakpoint
CREATE TABLE "quotes" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"order_id" uuid NOT NULL,
	"price_step_id" uuid NOT NULL,
	"modifiers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"subtotal_cents" bigint NOT NULL,
	"modifiers_cents" bigint DEFAULT 0 NOT NULL,
	"travel_fee_cents" bigint DEFAULT 0 NOT NULL,
	"total_cents" bigint NOT NULL,
	"target_ok" boolean DEFAULT false NOT NULL,
	"sent_at" timestamp with time zone,
	"valid_until" timestamp with time zone,
	"response" "quote_response",
	"responded_at" timestamp with time zone,
	"refusal_reason" "refusal_reason",
	"pdf_file_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "quotes_subtotal" CHECK ("quotes"."subtotal_cents" >= 0),
	CONSTRAINT "quotes_modifiers_cents" CHECK ("quotes"."modifiers_cents" >= 0),
	CONSTRAINT "quotes_travel_fee" CHECK ("quotes"."travel_fee_cents" >= 0),
	CONSTRAINT "quotes_total_sum" CHECK ("quotes"."total_cents" = "quotes"."subtotal_cents" + "quotes"."modifiers_cents" + "quotes"."travel_fee_cents"),
	CONSTRAINT "quotes_modifiers_object" CHECK (jsonb_typeof("quotes"."modifiers") = 'object'),
	CONSTRAINT "quotes_sent_valid" CHECK (("quotes"."sent_at" is null) = ("quotes"."valid_until" is null)),
	CONSTRAINT "quotes_valid_after_sent" CHECK ("quotes"."valid_until" is null or "quotes"."valid_until" > "quotes"."sent_at"),
	CONSTRAINT "quotes_response_sent" CHECK ("quotes"."response" is null or "quotes"."sent_at" is not null),
	CONSTRAINT "quotes_response_time" CHECK (("quotes"."response" is null) = ("quotes"."responded_at" is null)),
	CONSTRAINT "quotes_refusal_reason" CHECK (("quotes"."response" is not distinct from 'refused') = ("quotes"."refusal_reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "services" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"code" text NOT NULL,
	"name_ru" text NOT NULL,
	"name_pt" text NOT NULL,
	"pt_phrase" text,
	"unit" "service_unit" DEFAULT 'piece' NOT NULL,
	"base_price_cents" bigint NOT NULL,
	"b2b_price_cents" bigint NOT NULL,
	"est_minutes" integer,
	"consumables_est_cents" bigint DEFAULT 0 NOT NULL,
	"upsell" boolean DEFAULT false NOT NULL,
	"combo" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "services_code_format" CHECK ("services"."code" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "services_base_price" CHECK ("services"."base_price_cents" >= 0),
	CONSTRAINT "services_b2b_price" CHECK ("services"."b2b_price_cents" >= 0),
	CONSTRAINT "services_consumables" CHECK ("services"."consumables_est_cents" >= 0),
	CONSTRAINT "services_est_minutes" CHECK ("services"."est_minutes" is null or "services"."est_minutes" > 0)
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"order_id" uuid NOT NULL,
	"installer_id" uuid NOT NULL,
	"scheduled_at" timestamp with time zone,
	"planned_minutes" integer,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"start_geo" jsonb,
	"checklist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"photos_before" integer DEFAULT 0 NOT NULL,
	"photos_after" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "jobs_planned_minutes" CHECK ("jobs"."planned_minutes" is null or "jobs"."planned_minutes" > 0),
	CONSTRAINT "jobs_finished_after_start" CHECK ("jobs"."finished_at" is null or ("jobs"."started_at" is not null and "jobs"."finished_at" >= "jobs"."started_at")),
	CONSTRAINT "jobs_photos" CHECK ("jobs"."photos_before" >= 0 and "jobs"."photos_after" >= 0),
	CONSTRAINT "jobs_checklist_array" CHECK (jsonb_typeof("jobs"."checklist") = 'array'),
	CONSTRAINT "jobs_start_geo" CHECK (case
        when "jobs"."start_geo" is null then true
        when jsonb_typeof("jobs"."start_geo" -> 'lat') = 'number' and jsonb_typeof("jobs"."start_geo" -> 'lng') = 'number'
          then ("jobs"."start_geo" ->> 'lat')::numeric between -90 and 90
           and ("jobs"."start_geo" ->> 'lng')::numeric between -180 and 180
        else false
      end)
);
--> statement-breakpoint
CREATE TABLE "order_installers" (
	"order_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"share_bp" integer DEFAULT 10000 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_installers_order_id_user_id_pk" PRIMARY KEY("order_id","user_id"),
	CONSTRAINT "order_installers_share_bp" CHECK ("order_installers"."share_bp" between 1 and 10000)
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"number" integer GENERATED BY DEFAULT AS IDENTITY (sequence name "orders_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"client_id" uuid NOT NULL,
	"lead_id" uuid,
	"city_id" uuid NOT NULL,
	"status" "order_status" DEFAULT 'new_lead' NOT NULL,
	"title" text NOT NULL,
	"scheduled_at" timestamp with time zone,
	"final_amount_cents" bigint,
	"payment_method" "payment_method",
	"paid_at" timestamp with time zone,
	"nfse_status" "nfse_status" DEFAULT 'not_issued' NOT NULL,
	"review_status" "review_status" DEFAULT 'not_yet' NOT NULL,
	"lost_reason" "refusal_reason",
	"margin_snapshot" jsonb,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "orders_number_positive" CHECK ("orders"."number" > 0),
	CONSTRAINT "orders_final_amount" CHECK ("orders"."final_amount_cents" is null or "orders"."final_amount_cents" >= 0),
	CONSTRAINT "orders_amount_when_billed" CHECK ("orders"."status" not in ('awaiting_payment', 'partially_paid', 'paid') or "orders"."final_amount_cents" is not null),
	CONSTRAINT "orders_paid_at" CHECK (("orders"."status" = 'paid') = ("orders"."paid_at" is not null)),
	CONSTRAINT "orders_lost_reason" CHECK (("orders"."status" = 'lost') = ("orders"."lost_reason" is not null)),
	CONSTRAINT "orders_margin_snapshot_object" CHECK ("orders"."margin_snapshot" is null or jsonb_typeof("orders"."margin_snapshot") = 'object')
);
--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_city_id_cities_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."cities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_city_id_cities_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."cities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_price_step_id_price_steps_id_fk" FOREIGN KEY ("price_step_id") REFERENCES "public"."price_steps"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_pdf_file_id_files_id_fk" FOREIGN KEY ("pdf_file_id") REFERENCES "public"."files"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_order_installer_fk" FOREIGN KEY ("order_id","installer_id") REFERENCES "public"."order_installers"("order_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_installers" ADD CONSTRAINT "order_installers_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_installers" ADD CONSTRAINT "order_installers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_city_id_cities_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."cities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "clients_phone_e164_key" ON "clients" USING btree ("phone_e164");--> statement-breakpoint
CREATE INDEX "clients_city_idx" ON "clients" USING btree ("city_id");--> statement-breakpoint
CREATE INDEX "clients_partner_idx" ON "clients" USING btree ("partner_id");--> statement-breakpoint
CREATE INDEX "leads_client_idx" ON "leads" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "leads_first_message_idx" ON "leads" USING btree ("first_message_at");--> statement-breakpoint
CREATE INDEX "leads_campaign_idx" ON "leads" USING btree ("campaign_code");--> statement-breakpoint
CREATE INDEX "partners_status_idx" ON "partners" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "price_steps_code_from_key" ON "price_steps" USING btree ("code","active_from");--> statement-breakpoint
CREATE UNIQUE INDEX "quote_items_quote_position_key" ON "quote_items" USING btree ("quote_id","position");--> statement-breakpoint
CREATE INDEX "quote_items_service_idx" ON "quote_items" USING btree ("service_id");--> statement-breakpoint
CREATE INDEX "quotes_order_idx" ON "quotes" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "quotes_price_step_idx" ON "quotes" USING btree ("price_step_id");--> statement-breakpoint
CREATE INDEX "quotes_sent_idx" ON "quotes" USING btree ("sent_at");--> statement-breakpoint
CREATE UNIQUE INDEX "services_code_key" ON "services" USING btree ("code");--> statement-breakpoint
CREATE INDEX "jobs_order_idx" ON "jobs" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "jobs_installer_scheduled_idx" ON "jobs" USING btree ("installer_id","scheduled_at");--> statement-breakpoint
CREATE INDEX "order_installers_user_idx" ON "order_installers" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_number_key" ON "orders" USING btree ("number");--> statement-breakpoint
CREATE INDEX "orders_status_idx" ON "orders" USING btree ("status");--> statement-breakpoint
CREATE INDEX "orders_client_idx" ON "orders" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "orders_city_scheduled_idx" ON "orders" USING btree ("city_id","scheduled_at");--> statement-breakpoint
CREATE INDEX "orders_paid_idx" ON "orders" USING btree ("paid_at");