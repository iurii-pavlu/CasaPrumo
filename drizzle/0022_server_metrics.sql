-- B-44a: server health (docs/BACKEND.md §19). The worker's server_metrics_collect job writes one row a
-- minute; server_metrics_rollup keeps 30 days of minutes and one year of hourly averages. Only the
-- owner (Settings → Server) and the server ("system") read or write it (row-level security, B-11);
-- grants to casaprumo_app come from the default privileges of migration 0002.
CREATE TABLE "server_metrics" (
	"resolution" text NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"samples" integer DEFAULT 1 NOT NULL,
	"load1_x100" integer,
	"load5_x100" integer,
	"load15_x100" integer,
	"cores" smallint,
	"mem_used_mib" integer,
	"mem_total_mib" integer,
	"swap_used_mib" integer,
	"swap_total_mib" integer,
	"disk_used_mib" bigint,
	"disk_total_mib" bigint,
	"uptime_seconds" bigint,
	"db_size_mib" integer,
	"db_connections" integer,
	"queue_backlog" integer,
	"wal_lag_minutes" integer,
	"backup_age_minutes" integer,
	CONSTRAINT "server_metrics_resolution_ts_pk" PRIMARY KEY("resolution","ts"),
	CONSTRAINT "server_metrics_resolution" CHECK ("server_metrics"."resolution" in ('minute', 'hour')),
	CONSTRAINT "server_metrics_samples" CHECK ("server_metrics"."samples" >= 1)
);
--> statement-breakpoint
ALTER TABLE server_metrics ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY server_metrics_read ON server_metrics FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'system'));
--> statement-breakpoint
CREATE POLICY server_metrics_write ON server_metrics FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (app_scope_in('system'));
