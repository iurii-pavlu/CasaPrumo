-- B-32a: notification rules and the send queue (docs/BACKEND.md §16.3). Services queue one row per
-- person in notification_outbox; the notification_dispatch job sends them by the rules. Only the
-- owner and the server ("system": webhooks, the worker) read or write these tables (row-level
-- security, B-11); grants to casaprumo_app come from the default privileges of migration 0002.
CREATE TABLE "notification_outbox" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"event_type" text NOT NULL,
	"entity_type" text,
	"entity_id" text,
	"dedupe_key" text NOT NULL,
	"user_id" uuid NOT NULL,
	"texts" jsonb NOT NULL,
	"urgent" boolean DEFAULT false NOT NULL,
	"delivery" text DEFAULT 'instant' NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"sent_at" timestamp with time zone,
	"provider" text,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_outbox_status" CHECK ("notification_outbox"."status" in ('pending', 'sent', 'skipped', 'failed')),
	CONSTRAINT "notification_outbox_delivery" CHECK ("notification_outbox"."delivery" in ('instant', 'hourly', 'daily', 'weekly')),
	CONSTRAINT "notification_outbox_texts_object" CHECK (jsonb_typeof("notification_outbox"."texts") = 'object'),
	CONSTRAINT "notification_outbox_sent" CHECK (("notification_outbox"."status" = 'sent') = ("notification_outbox"."sent_at" is not null)),
	CONSTRAINT "notification_outbox_attempts" CHECK ("notification_outbox"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "notification_rules" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"event_type" text NOT NULL,
	"enabled" boolean NOT NULL,
	"recipients" text NOT NULL,
	"delivery" text NOT NULL,
	"at" text,
	"urgent" boolean NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_rules_recipients" CHECK ("notification_rules"."recipients" in ('owner', 'ownerAndInstaller')),
	CONSTRAINT "notification_rules_delivery" CHECK ("notification_rules"."delivery" in ('instant', 'hourly', 'daily', 'weekly'))
);
--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_rules" ADD CONSTRAINT "notification_rules_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_outbox_pending_idx" ON "notification_outbox" USING btree ("due_at") WHERE "notification_outbox"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "notification_outbox_dedupe_idx" ON "notification_outbox" USING btree ("dedupe_key","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_rules_event_key" ON "notification_rules" USING btree ("event_type");
--> statement-breakpoint
ALTER TABLE notification_rules ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY notification_rules_read ON notification_rules FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'system'));
--> statement-breakpoint
CREATE POLICY notification_rules_write ON notification_rules FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
ALTER TABLE notification_outbox ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY notification_outbox_read ON notification_outbox FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'system'));
--> statement-breakpoint
CREATE POLICY notification_outbox_write ON notification_outbox FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
