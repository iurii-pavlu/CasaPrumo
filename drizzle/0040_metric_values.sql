-- C-13: what each metric was on each São Paulo day, per city and channel (docs/BACKEND.md §20.1).
-- Written by the jobs metrics_refresh (every 15 min) and metrics_snapshot (nightly) with the
-- calculation the Metrics screen shows live (src/server/metrics/daily.ts). The rows of a day add up:
-- a figure of any period is sum(numerator) / sum(denominator), never an average of value.
CREATE TABLE "metric_values" (
	"metric_key" text NOT NULL,
	"date" date NOT NULL,
	"city_id" uuid,
	"channel" "lead_source",
	"numerator" bigint,
	"denominator" bigint,
	"value" numeric(16, 2),
	"n" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "metric_values_key" UNIQUE NULLS NOT DISTINCT("metric_key","date","city_id","channel"),
	CONSTRAINT "metric_values_n" CHECK ("metric_values"."n" >= 0),
	CONSTRAINT "metric_values_denominator" CHECK ("metric_values"."denominator" >= 0)
);
--> statement-breakpoint
ALTER TABLE "metric_values" ADD CONSTRAINT "metric_values_metric_key_metric_definitions_key_fk" FOREIGN KEY ("metric_key") REFERENCES "public"."metric_definitions"("key") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_values" ADD CONSTRAINT "metric_values_city_id_cities_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."cities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "metric_values_date_idx" ON "metric_values" USING btree ("date");
--> statement-breakpoint
-- As the registry (0039): the owner reads every metric, a manager all but the owner's own (the
-- margin, docs/BACKEND.md §4.5), nobody else any, an ads contractor included. Only the jobs write.
ALTER TABLE metric_values ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY metric_values_read ON metric_values FOR SELECT TO casaprumo_app
  USING (
    app_scope_in('owner', 'system')
    OR (
      app_scope_in('manager')
      AND EXISTS (SELECT 1 FROM metric_definitions d WHERE d.key = metric_key AND NOT d.owner_only)
    )
  );
--> statement-breakpoint
CREATE POLICY metric_values_write ON metric_values FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (app_scope_in('system'));
