CREATE TYPE "public"."app_module" AS ENUM('goals', 'orders', 'jobs', 'finance', 'team', 'marketing', 'metrics', 'social', 'partners', 'mailing', 'reports', 'partner-panel', 'settings');--> statement-breakpoint
CREATE TYPE "public"."audit_actor_type" AS ENUM('user', 'system', 'job', 'webhook', 'agent');--> statement-breakpoint
CREATE TYPE "public"."audit_channel" AS ENUM('web', 'phone', 'api', 'webhook', 'schedule', 'agent');--> statement-breakpoint
CREATE TYPE "public"."audit_result" AS ENUM('ok', 'error');--> statement-breakpoint
CREATE TYPE "public"."audit_section" AS ENUM('goals', 'orders', 'jobs', 'finance', 'team', 'marketing', 'social', 'partners', 'mailing', 'reports', 'settings', 'auth');--> statement-breakpoint
CREATE TYPE "public"."backup_kind" AS ENUM('full', 'wal', 'files', 'verify', 'restore_test');--> statement-breakpoint
CREATE TYPE "public"."run_status" AS ENUM('running', 'ok', 'failed');--> statement-breakpoint
CREATE TYPE "public"."user_locale" AS ENUM('ru', 'pt-BR');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('owner', 'manager', 'installer', 'contractor', 'accountant');--> statement-breakpoint
CREATE TYPE "public"."user_status" AS ENUM('invited', 'active', 'inactive');--> statement-breakpoint
CREATE TABLE "role_permissions" (
	"role" "user_role" NOT NULL,
	"module" "app_module" NOT NULL,
	"can_view" boolean DEFAULT false NOT NULL,
	"can_edit" boolean DEFAULT false NOT NULL,
	"can_export" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_permissions_role_module_pk" PRIMARY KEY("role","module"),
	CONSTRAINT "role_permissions_view_first" CHECK ("role_permissions"."can_view" or not ("role_permissions"."can_edit" or "role_permissions"."can_export"))
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone_e164" text,
	"role" "user_role" NOT NULL,
	"position" text,
	"status" "user_status" DEFAULT 'invited' NOT NULL,
	"locale" "user_locale" DEFAULT 'ru' NOT NULL,
	"totp_enabled" boolean DEFAULT false NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_phone_e164_format" CHECK ("users"."phone_e164" is null or "users"."phone_e164" ~ '^\+[1-9][0-9]{7,14}$')
);
--> statement-breakpoint
CREATE TABLE "cities" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"code" text NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"launched" boolean DEFAULT false NOT NULL,
	"launched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cities_code_format" CHECK ("cities"."code" ~ '^[A-Z]{2,4}$'),
	CONSTRAINT "cities_launched_at" CHECK ("cities"."launched" or "cities"."launched_at" is null)
);
--> statement-breakpoint
CREATE TABLE "stage_cities" (
	"stage_id" uuid NOT NULL,
	"city_id" uuid NOT NULL,
	CONSTRAINT "stage_cities_stage_id_city_id_pk" PRIMARY KEY("stage_id","city_id")
);
--> statement-breakpoint
CREATE TABLE "stages" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"name" text NOT NULL,
	"okr_set_id" uuid,
	"launch_rule" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"seq" bigserial NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"local_time" timestamp GENERATED ALWAYS AS ((occurred_at at time zone 'America/Sao_Paulo')) STORED,
	"actor_type" "audit_actor_type" NOT NULL,
	"actor_id" uuid,
	"actor_role" "user_role",
	"section" "audit_section" NOT NULL,
	"entity_type" text,
	"entity_id" text,
	"action" text NOT NULL,
	"channel" "audit_channel" NOT NULL,
	"summary_ru" text NOT NULL,
	"diff" jsonb,
	"request_id" text,
	"ip" "inet",
	"user_agent" text,
	"result" "audit_result" DEFAULT 'ok' NOT NULL,
	"error_code" text,
	"prev_hash" text,
	"hash" text NOT NULL,
	CONSTRAINT "audit_events_prev_hash_key" UNIQUE NULLS NOT DISTINCT("prev_hash"),
	CONSTRAINT "audit_events_hash_format" CHECK ("audit_events"."hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "audit_events_prev_hash_format" CHECK ("audit_events"."prev_hash" is null or "audit_events"."prev_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "audit_events_error_code" CHECK (("audit_events"."result" = 'error') = ("audit_events"."error_code" is not null))
);
--> statement-breakpoint
CREATE TABLE "backup_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"kind" "backup_kind" NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" "run_status" DEFAULT 'running' NOT NULL,
	"size_bytes" bigint,
	"location" text,
	"checksum" text,
	"error" text,
	CONSTRAINT "backup_runs_finished" CHECK (("backup_runs"."status" = 'running') = ("backup_runs"."finished_at" is null)),
	CONSTRAINT "backup_runs_size" CHECK ("backup_runs"."size_bytes" is null or "backup_runs"."size_bytes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "files" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"s3_key" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"entity_type" text,
	"entity_id" uuid,
	"exif_stripped" boolean DEFAULT false NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "files_size_range" CHECK ("files"."size_bytes" >= 0 and "files"."size_bytes" < 1073741824)
);
--> statement-breakpoint
CREATE TABLE "job_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"job" text NOT NULL,
	"boss_job_id" text,
	"attempt" integer DEFAULT 1 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" "run_status" DEFAULT 'running' NOT NULL,
	"error" text,
	CONSTRAINT "job_runs_attempt_positive" CHECK ("job_runs"."attempt" > 0),
	CONSTRAINT "job_runs_finished" CHECK (("job_runs"."status" = 'running') = ("job_runs"."finished_at" is null))
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settings_version_positive" CHECK ("settings"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "stage_cities" ADD CONSTRAINT "stage_cities_stage_id_stages_id_fk" FOREIGN KEY ("stage_id") REFERENCES "public"."stages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stage_cities" ADD CONSTRAINT "stage_cities_city_id_cities_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."cities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_lower_key" ON "users" USING btree (lower("email"));--> statement-breakpoint
CREATE UNIQUE INDEX "cities_code_key" ON "cities" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "cities_slug_key" ON "cities" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "audit_events_seq_key" ON "audit_events" USING btree ("seq");--> statement-breakpoint
CREATE UNIQUE INDEX "audit_events_hash_key" ON "audit_events" USING btree ("hash");--> statement-breakpoint
CREATE INDEX "audit_events_occurred_idx" ON "audit_events" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "audit_events_actor_idx" ON "audit_events" USING btree ("actor_id","occurred_at");--> statement-breakpoint
CREATE INDEX "audit_events_entity_idx" ON "audit_events" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "backup_runs_kind_started_idx" ON "backup_runs" USING btree ("kind","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "files_s3_key_key" ON "files" USING btree ("s3_key");--> statement-breakpoint
CREATE INDEX "files_entity_idx" ON "files" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "job_runs_job_started_idx" ON "job_runs" USING btree ("job","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "settings_key_version_key" ON "settings" USING btree ("key","version");--> statement-breakpoint
CREATE INDEX "settings_key_effective_idx" ON "settings" USING btree ("key","effective_from");