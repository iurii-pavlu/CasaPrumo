-- B-43b: updates from the panel (docs/BACKEND.md §18, docs/adr/0015-updater-agent.md). The owner's
-- command waits in updater_requests until the worker sends it to the updater agent on the host; the
-- worker copies the agent's reports into updater_state (one row) and update_runs (the history). Only
-- the owner reads them and adds requests in their own name; only the worker ("system") writes the rest
-- (row-level security, B-11). Grants to casaprumo_app come from the default privileges of migration 0002.
CREATE TABLE "update_runs" (
	"run_id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"version" text,
	"from_version" text,
	"requested_by" uuid,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"seconds" integer,
	"outcome" text NOT NULL,
	"message" text,
	"migrated" boolean,
	"before_migration_at" timestamp with time zone,
	"requires_reboot" boolean DEFAULT false NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "update_runs_kind" CHECK ("update_runs"."kind" in ('install', 'rollback', 'reboot')),
	CONSTRAINT "update_runs_outcome" CHECK ("update_runs"."outcome" in ('done', 'rolled_back', 'aborted', 'failed', 'scheduled', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "updater_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"command" text NOT NULL,
	"args" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"requested_by" uuid NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"answered_at" timestamp with time zone,
	"ok" boolean,
	"error_code" text,
	"result" jsonb,
	CONSTRAINT "updater_requests_command" CHECK ("updater_requests"."command" in ('check', 'install', 'rollback', 'reboot'))
);
--> statement-breakpoint
CREATE TABLE "updater_state" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"health" jsonb,
	"run" jsonb,
	"previous_version" text,
	"last_check" jsonb,
	"last_check_at" timestamp with time zone,
	"announced_version" text,
	"synced_at" timestamp with time zone,
	"sync_error" text,
	CONSTRAINT "updater_state_one_row" CHECK ("updater_state"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE "update_runs" ADD CONSTRAINT "update_runs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "updater_requests" ADD CONSTRAINT "updater_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "update_runs_started" ON "update_runs" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "updater_requests_waiting" ON "updater_requests" USING btree ("requested_at") WHERE "updater_requests"."answered_at" is null;
--> statement-breakpoint
ALTER TABLE updater_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE update_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE updater_state ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY updater_requests_read ON updater_requests FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'system'));
--> statement-breakpoint
-- The owner adds a request in their own name, unanswered; only the worker answers, changes or removes one.
CREATE POLICY updater_requests_write ON updater_requests FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (
    app_scope_in('system')
    OR (app_scope_role() = 'owner' AND requested_by = app_scope_user()
      AND sent_at IS NULL AND answered_at IS NULL AND ok IS NULL AND error_code IS NULL AND result IS NULL));
--> statement-breakpoint
CREATE POLICY update_runs_read ON update_runs FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'system'));
--> statement-breakpoint
CREATE POLICY update_runs_write ON update_runs FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (app_scope_in('system'));
--> statement-breakpoint
CREATE POLICY updater_state_read ON updater_state FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'system'));
--> statement-breakpoint
CREATE POLICY updater_state_write ON updater_state FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (app_scope_in('system'));
