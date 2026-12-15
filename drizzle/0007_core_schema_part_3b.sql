CREATE TYPE "public"."case_status" AS ENUM('open', 'in_progress', 'resolved');--> statement-breakpoint
CREATE TYPE "public"."case_type" AS ENUM('complaint', 'warranty');--> statement-breakpoint
CREATE TYPE "public"."follow_up_kind" AS ENUM('retorno_24h', 'ultimo_72h');--> statement-breakpoint
CREATE TYPE "public"."follow_up_status" AS ENUM('pending', 'sent_marked', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."funnel_stage" AS ENUM('dialog_started', 'lead_qualified', 'quote_sent', 'quote_accepted', 'paid', 'review_5star', 'repeat_order', 'referral_lead');--> statement-breakpoint
CREATE TYPE "public"."kr_unit" AS ENUM('count', 'percent', 'moneyCents', 'boolean');--> statement-breakpoint
CREATE TYPE "public"."message_kind" AS ENUM('marketing', 'service');--> statement-breakpoint
CREATE TYPE "public"."message_status" AS ENUM('prepared', 'opened', 'sent_marked');--> statement-breakpoint
CREATE TYPE "public"."metric_event_source" AS ENUM('app', 'bot', 'webhook', 'job');--> statement-breakpoint
CREATE TYPE "public"."review_platform" AS ENUM('google');--> statement-breakpoint
CREATE TYPE "public"."review_request_status" AS ENUM('queued', 'sent', 'received', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."stock_reason" AS ENUM('opening', 'purchase', 'job_use', 'return', 'adjustment');--> statement-breakpoint
CREATE TYPE "public"."task_source" AS ENUM('manual', 'planner_draft');--> statement-breakpoint
CREATE TYPE "public"."task_status" AS ENUM('todo', 'in_progress', 'scheduled', 'done');--> statement-breakpoint
CREATE TABLE "cases" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"order_id" uuid NOT NULL,
	"type" "case_type" NOT NULL,
	"status" "case_status" DEFAULT 'open' NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sla_due_at" timestamp with time zone NOT NULL,
	"owner_id" uuid,
	"description" text NOT NULL,
	"resolution" text,
	"resolved_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "cases_sla_after_open" CHECK ("cases"."sla_due_at" > "cases"."opened_at"),
	CONSTRAINT "cases_description" CHECK (length(trim("cases"."description")) > 0),
	CONSTRAINT "cases_resolved" CHECK (("cases"."status" = 'resolved') = ("cases"."resolved_at" is not null)
        and ("cases"."resolved_at" is null or "cases"."resolved_at" >= "cases"."opened_at"))
);
--> statement-breakpoint
CREATE TABLE "reviews" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"platform" "review_platform" DEFAULT 'google' NOT NULL,
	"external_id" text,
	"order_id" uuid,
	"client_id" uuid,
	"rating" smallint NOT NULL,
	"author_masked" text,
	"received_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "reviews_rating" CHECK ("reviews"."rating" between 1 and 5)
);
--> statement-breakpoint
CREATE TABLE "follow_ups" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"quote_id" uuid NOT NULL,
	"kind" "follow_up_kind" NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"status" "follow_up_status" DEFAULT 'pending' NOT NULL,
	"message_id" uuid,
	"sent_marked_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "follow_ups_sent" CHECK (("follow_ups"."status" = 'sent_marked') = ("follow_ups"."sent_marked_at" is not null)),
	CONSTRAINT "follow_ups_cancelled" CHECK (("follow_ups"."status" = 'cancelled') = ("follow_ups"."cancelled_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "message_queue" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"client_id" uuid NOT NULL,
	"template_id" uuid,
	"order_id" uuid,
	"kind" "message_kind" NOT NULL,
	"rendered_text" text NOT NULL,
	"wa_link" text NOT NULL,
	"status" "message_status" DEFAULT 'prepared' NOT NULL,
	"campaign" text,
	"opened_at" timestamp with time zone,
	"sent_marked_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_queue_wa_link" CHECK ("message_queue"."wa_link" like 'https://wa.me/%'),
	CONSTRAINT "message_queue_text" CHECK (length(trim("message_queue"."rendered_text")) > 0),
	CONSTRAINT "message_queue_status_times" CHECK (("message_queue"."status" = 'prepared' or "message_queue"."opened_at" is not null)
        and (("message_queue"."status" = 'sent_marked') = ("message_queue"."sent_marked_at" is not null)))
);
--> statement-breakpoint
CREATE TABLE "message_templates" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"code" text NOT NULL,
	"lang" "user_locale" DEFAULT 'pt-BR' NOT NULL,
	"kind" "message_kind" NOT NULL,
	"name_ru" text NOT NULL,
	"name_pt" text NOT NULL,
	"purpose_ru" text,
	"purpose_pt" text,
	"body" text NOT NULL,
	"variables" text[] DEFAULT '{}'::text[] NOT NULL,
	"promo" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "message_templates_code_format" CHECK ("message_templates"."code" ~ '^[A-Z0-9_]{2,20}$'),
	CONSTRAINT "message_templates_body" CHECK (length(trim("message_templates"."body")) > 0)
);
--> statement-breakpoint
CREATE TABLE "review_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"order_id" uuid NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"status" "review_request_status" DEFAULT 'queued' NOT NULL,
	"message_id" uuid,
	"sent_at" timestamp with time zone,
	"review_received_at" timestamp with time zone,
	"review_id" uuid,
	"rating" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_requests_sent" CHECK (("review_requests"."status" in ('sent', 'received')) = ("review_requests"."sent_at" is not null)),
	CONSTRAINT "review_requests_received" CHECK (("review_requests"."status" = 'received') = ("review_requests"."review_received_at" is not null)
        and ("review_requests"."rating" is null or "review_requests"."status" = 'received')
        and ("review_requests"."review_id" is null or "review_requests"."status" = 'received')),
	CONSTRAINT "review_requests_rating" CHECK ("review_requests"."rating" is null or "review_requests"."rating" between 1 and 5)
);
--> statement-breakpoint
CREATE TABLE "checkins" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"kr_id" uuid NOT NULL,
	"value" bigint NOT NULL,
	"score_bp" integer NOT NULL,
	"confidence" smallint NOT NULL,
	"comment" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checkins_value" CHECK ("checkins"."value" >= 0),
	CONSTRAINT "checkins_score_bp" CHECK ("checkins"."score_bp" between 0 and 10000),
	CONSTRAINT "checkins_confidence" CHECK ("checkins"."confidence" between 1 and 10)
);
--> statement-breakpoint
CREATE TABLE "key_results" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"objective_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"label_ru" text,
	"label_pt" text,
	"unit" "kr_unit" NOT NULL,
	"target_value" bigint NOT NULL,
	"current_value" bigint DEFAULT 0 NOT NULL,
	"metric_binding" text,
	"score_bp" integer,
	"confidence" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "key_results_position" CHECK ("key_results"."position" > 0),
	CONSTRAINT "key_results_label" CHECK (coalesce(length(trim("key_results"."label_ru")), 0) > 0 or coalesce(length(trim("key_results"."label_pt")), 0) > 0),
	CONSTRAINT "key_results_values" CHECK ("key_results"."target_value" >= 0 and "key_results"."current_value" >= 0),
	CONSTRAINT "key_results_boolean" CHECK ("key_results"."unit" <> 'boolean' or ("key_results"."target_value" in (0, 1) and "key_results"."current_value" in (0, 1))),
	CONSTRAINT "key_results_score_bp" CHECK ("key_results"."score_bp" is null or "key_results"."score_bp" between 0 and 10000),
	CONSTRAINT "key_results_confidence" CHECK ("key_results"."confidence" is null or "key_results"."confidence" between 1 and 10)
);
--> statement-breakpoint
CREATE TABLE "objectives" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"sprint_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"area_ru" text,
	"area_pt" text,
	"title_ru" text,
	"title_pt" text,
	"score_bp" integer,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "objectives_position" CHECK ("objectives"."position" > 0),
	CONSTRAINT "objectives_title" CHECK (coalesce(length(trim("objectives"."title_ru")), 0) > 0 or coalesce(length(trim("objectives"."title_pt")), 0) > 0),
	CONSTRAINT "objectives_score_bp" CHECK ("objectives"."score_bp" is null or "objectives"."score_bp" between 0 and 10000)
);
--> statement-breakpoint
CREATE TABLE "sprints" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"name" text NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"omtm_metric_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sprints_dates" CHECK ("sprints"."ends_on" >= "sprints"."starts_on"),
	CONSTRAINT "sprints_name" CHECK (length(trim("sprints"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"assignee_id" uuid NOT NULL,
	"kr_id" uuid,
	"title_ru" text,
	"title_pt" text,
	"due_date" date,
	"status" "task_status" DEFAULT 'todo' NOT NULL,
	"source" "task_source" DEFAULT 'manual' NOT NULL,
	"done_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "tasks_title" CHECK (coalesce(length(trim("tasks"."title_ru")), 0) > 0 or coalesce(length(trim("tasks"."title_pt")), 0) > 0),
	CONSTRAINT "tasks_done_at" CHECK (("tasks"."status" = 'done') = ("tasks"."done_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "inventory_items" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"code" text NOT NULL,
	"name_ru" text NOT NULL,
	"name_pt" text NOT NULL,
	"unit_ru" text NOT NULL,
	"unit_pt" text NOT NULL,
	"min_qty" integer DEFAULT 0 NOT NULL,
	"cost_cents" bigint DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "inventory_items_code_format" CHECK ("inventory_items"."code" ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
	CONSTRAINT "inventory_items_min_qty" CHECK ("inventory_items"."min_qty" >= 0),
	CONSTRAINT "inventory_items_cost" CHECK ("inventory_items"."cost_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"item_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"reason" "stock_reason" NOT NULL,
	"job_id" uuid,
	"user_id" uuid,
	"unit_cost_cents" bigint,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_qty" CHECK ("stock_movements"."qty" <> 0),
	CONSTRAINT "stock_movements_direction" CHECK (case "stock_movements"."reason"
        when 'opening' then "stock_movements"."qty" > 0
        when 'purchase' then "stock_movements"."qty" > 0
        when 'return' then "stock_movements"."qty" > 0
        when 'job_use' then "stock_movements"."qty" < 0 and "stock_movements"."job_id" is not null
        else true
      end),
	CONSTRAINT "stock_movements_unit_cost" CHECK ("stock_movements"."unit_cost_cents" is null or ("stock_movements"."unit_cost_cents" >= 0 and "stock_movements"."reason" = 'purchase'))
);
--> statement-breakpoint
CREATE TABLE "tool_assignments" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"tool_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"returned_at" timestamp with time zone,
	"issued_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tool_assignments_returned" CHECK ("tool_assignments"."returned_at" is null or "tool_assignments"."returned_at" >= "tool_assignments"."issued_at")
);
--> statement-breakpoint
CREATE TABLE "tools" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"name_ru" text NOT NULL,
	"name_pt" text NOT NULL,
	"serial" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tools_serial" CHECK (length(trim("tools"."serial")) > 0)
);
--> statement-breakpoint
CREATE TABLE "metric_events" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"stage" "funnel_stage" NOT NULL,
	"channel" "lead_source",
	"campaign_code" text,
	"city_id" uuid,
	"client_id" uuid,
	"lead_id" uuid,
	"order_id" uuid,
	"value_cents" bigint,
	"source" "metric_event_source" NOT NULL,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "metric_events_campaign_format" CHECK ("metric_events"."campaign_code" is null or "metric_events"."campaign_code" ~ '^[A-Z0-9]{2,12}$'),
	CONSTRAINT "metric_events_value" CHECK ("metric_events"."value_cents" is null or "metric_events"."value_cents" >= 0),
	CONSTRAINT "metric_events_order_steps" CHECK ("metric_events"."stage" not in ('quote_sent', 'quote_accepted', 'paid', 'repeat_order') or "metric_events"."order_id" is not null),
	CONSTRAINT "metric_events_paid_value" CHECK ("metric_events"."stage" <> 'paid' or "metric_events"."value_cents" is not null)
);
--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_message_id_message_queue_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message_queue"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_queue" ADD CONSTRAINT "message_queue_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_queue" ADD CONSTRAINT "message_queue_template_id_message_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."message_templates"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_queue" ADD CONSTRAINT "message_queue_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_queue" ADD CONSTRAINT "message_queue_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_message_id_message_queue_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message_queue"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_review_id_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."reviews"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkins" ADD CONSTRAINT "checkins_kr_id_key_results_id_fk" FOREIGN KEY ("kr_id") REFERENCES "public"."key_results"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkins" ADD CONSTRAINT "checkins_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "key_results" ADD CONSTRAINT "key_results_objective_id_objectives_id_fk" FOREIGN KEY ("objective_id") REFERENCES "public"."objectives"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "objectives" ADD CONSTRAINT "objectives_sprint_id_sprints_id_fk" FOREIGN KEY ("sprint_id") REFERENCES "public"."sprints"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "objectives" ADD CONSTRAINT "objectives_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_kr_id_key_results_id_fk" FOREIGN KEY ("kr_id") REFERENCES "public"."key_results"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_item_id_inventory_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inventory_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_assignments" ADD CONSTRAINT "tool_assignments_tool_id_tools_id_fk" FOREIGN KEY ("tool_id") REFERENCES "public"."tools"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_assignments" ADD CONSTRAINT "tool_assignments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_assignments" ADD CONSTRAINT "tool_assignments_issued_by_users_id_fk" FOREIGN KEY ("issued_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_events" ADD CONSTRAINT "metric_events_city_id_cities_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."cities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_events" ADD CONSTRAINT "metric_events_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_events" ADD CONSTRAINT "metric_events_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_events" ADD CONSTRAINT "metric_events_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cases_order_idx" ON "cases" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "cases_status_sla_idx" ON "cases" USING btree ("status","sla_due_at");--> statement-breakpoint
CREATE UNIQUE INDEX "reviews_platform_external_key" ON "reviews" USING btree ("platform","external_id");--> statement-breakpoint
CREATE INDEX "reviews_received_idx" ON "reviews" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "reviews_order_idx" ON "reviews" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "follow_ups_quote_kind_key" ON "follow_ups" USING btree ("quote_id","kind");--> statement-breakpoint
CREATE INDEX "follow_ups_due_idx" ON "follow_ups" USING btree ("status","due_at");--> statement-breakpoint
CREATE INDEX "message_queue_client_idx" ON "message_queue" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "message_queue_status_idx" ON "message_queue" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "message_queue_campaign_idx" ON "message_queue" USING btree ("campaign");--> statement-breakpoint
CREATE UNIQUE INDEX "message_templates_code_lang_key" ON "message_templates" USING btree ("code","lang");--> statement-breakpoint
CREATE UNIQUE INDEX "review_requests_order_key" ON "review_requests" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "review_requests_due_idx" ON "review_requests" USING btree ("status","due_at");--> statement-breakpoint
CREATE INDEX "checkins_kr_idx" ON "checkins" USING btree ("kr_id","created_at");--> statement-breakpoint
CREATE INDEX "key_results_objective_idx" ON "key_results" USING btree ("objective_id","position");--> statement-breakpoint
CREATE INDEX "objectives_sprint_idx" ON "objectives" USING btree ("sprint_id","position");--> statement-breakpoint
CREATE INDEX "sprints_starts_on_idx" ON "sprints" USING btree ("starts_on");--> statement-breakpoint
CREATE INDEX "tasks_assignee_due_idx" ON "tasks" USING btree ("assignee_id","due_date");--> statement-breakpoint
CREATE INDEX "tasks_kr_idx" ON "tasks" USING btree ("kr_id");--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_items_code_key" ON "inventory_items" USING btree ("code");--> statement-breakpoint
CREATE INDEX "stock_movements_item_idx" ON "stock_movements" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_movements_job_idx" ON "stock_movements" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tool_assignments_open_key" ON "tool_assignments" USING btree ("tool_id") WHERE "tool_assignments"."returned_at" is null;--> statement-breakpoint
CREATE INDEX "tool_assignments_user_idx" ON "tool_assignments" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tools_serial_key" ON "tools" USING btree ("serial");--> statement-breakpoint
CREATE UNIQUE INDEX "metric_events_idempotency_key" ON "metric_events" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "metric_events_stage_ts_idx" ON "metric_events" USING btree ("stage","ts");--> statement-breakpoint
CREATE INDEX "metric_events_city_ts_idx" ON "metric_events" USING btree ("city_id","ts");--> statement-breakpoint
CREATE INDEX "metric_events_channel_ts_idx" ON "metric_events" USING btree ("channel","ts");--> statement-breakpoint
CREATE INDEX "metric_events_order_idx" ON "metric_events" USING btree ("order_id");--> statement-breakpoint
ALTER TABLE "stages" ADD CONSTRAINT "stages_okr_set_id_sprints_id_fk" FOREIGN KEY ("okr_set_id") REFERENCES "public"."sprints"("id") ON DELETE set null ON UPDATE no action;