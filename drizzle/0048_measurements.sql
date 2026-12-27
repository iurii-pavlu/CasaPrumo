CREATE TYPE "public"."measurement_job_type" AS ENUM('curtains_blinds', 'tv_mount', 'furniture_assembly');--> statement-breakpoint
CREATE TYPE "public"."measurement_unit" AS ENUM('mm', 'cm', 'm');--> statement-breakpoint
CREATE TABLE "measurement_sets" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"order_id" uuid NOT NULL,
	"job_id" uuid,
	"job_type" "measurement_job_type" NOT NULL,
	"place" text,
	"taken_by" uuid NOT NULL,
	"taken_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "measurement_sets_place" CHECK ("measurement_sets"."place" is null or (length(trim("measurement_sets"."place")) > 0 and length("measurement_sets"."place") <= 80))
);
--> statement-breakpoint
CREATE TABLE "measurements" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"set_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"field" text NOT NULL,
	"label_ru" text NOT NULL,
	"label_pt" text NOT NULL,
	"value_mm" integer NOT NULL,
	"unit" "measurement_unit" NOT NULL,
	"note" text,
	"photo_file_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "measurements_position" CHECK ("measurements"."position" >= 0),
	CONSTRAINT "measurements_field_format" CHECK ("measurements"."field" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "measurements_labels" CHECK (length(trim("measurements"."label_ru")) > 0 and length(trim("measurements"."label_pt")) > 0),
	CONSTRAINT "measurements_value" CHECK ("measurements"."value_mm" between 0 and 100000),
	CONSTRAINT "measurements_note" CHECK ("measurements"."note" is null or (length(trim("measurements"."note")) > 0 and length("measurements"."note") <= 500))
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_id_order_key" UNIQUE("id","order_id");--> statement-breakpoint
ALTER TABLE "measurement_sets" ADD CONSTRAINT "measurement_sets_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measurement_sets" ADD CONSTRAINT "measurement_sets_taken_by_users_id_fk" FOREIGN KEY ("taken_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measurement_sets" ADD CONSTRAINT "measurement_sets_job_fk" FOREIGN KEY ("job_id","order_id") REFERENCES "public"."jobs"("id","order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measurements" ADD CONSTRAINT "measurements_set_id_measurement_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."measurement_sets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measurements" ADD CONSTRAINT "measurements_photo_file_id_files_id_fk" FOREIGN KEY ("photo_file_id") REFERENCES "public"."files"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "measurement_sets_order_idx" ON "measurement_sets" USING btree ("order_id","taken_at");--> statement-breakpoint
CREATE INDEX "measurement_sets_job_idx" ON "measurement_sets" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "measurements_set_field_key" ON "measurements" USING btree ("set_id","field");--> statement-breakpoint
CREATE UNIQUE INDEX "measurements_photo_file_key" ON "measurements" USING btree ("photo_file_id");
--> statement-breakpoint
-- C-06: who sees and writes measurements (docs/adr/0011-row-level-security.md). They show the
-- inside of a client's home, so only the people who work the order read them: the owner, the
-- manager and the server, and an installer on the order (its helpers too, as they see its visit,
-- B1c). The accountant and a contractor have no use for them and see none. An installer writes
-- nothing directly: the phone goes through src/server/measurements, which checks the person and
-- their job and writes as `system`, like Start and Finish. The owner and the manager may correct a
-- value (C-10). A record is corrected or put away (deleted_at), never removed: the app gets no DELETE.
ALTER TABLE measurement_sets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY measurement_sets_read ON measurement_sets FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM orders o WHERE o.id = measurement_sets.order_id)));
--> statement-breakpoint
CREATE POLICY measurement_sets_write ON measurement_sets FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
REVOKE DELETE ON measurement_sets FROM casaprumo_app;
--> statement-breakpoint
-- A row follows its set: whoever may read the set (the policy above applies inside the subquery) reads its values.
ALTER TABLE measurements ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY measurements_read ON measurements FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM measurement_sets s WHERE s.id = measurements.set_id)));
--> statement-breakpoint
CREATE POLICY measurements_write ON measurements FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
REVOKE DELETE ON measurements FROM casaprumo_app;
