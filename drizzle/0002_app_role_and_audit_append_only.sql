-- B-02: database role of the app, and the activity journal as append-only (docs/BACKEND.md §8.1, §14).
--
-- casaprumo_app is a group role without login. The app's login role (one per server, with its own
-- password, never in git) is made a member of it; the migrations keep running as the owner of the
-- tables. Owners and superusers ignore GRANTs, so the trigger below also guards audit_events
-- against the owner.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'casaprumo_app') THEN
    CREATE ROLE casaprumo_app NOLOGIN;
  END IF;
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO casaprumo_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE
  ON users, role_permissions, cities, stages, stage_cities, settings, files, job_runs, backup_runs
  TO casaprumo_app;
--> statement-breakpoint
-- Journal: read and append only. No UPDATE, DELETE, TRUNCATE, REFERENCES or TRIGGER.
REVOKE ALL ON audit_events FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT ON audit_events TO casaprumo_app;
--> statement-breakpoint
GRANT USAGE ON SEQUENCE audit_events_seq_seq TO casaprumo_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION uuid_generate_v7() TO casaprumo_app;
--> statement-breakpoint
-- Tables and sequences that later migrations create get the same read/write rights.
-- A later table that must be append-only revokes UPDATE and DELETE in its own migration.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO casaprumo_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO casaprumo_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_events_refuse_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER audit_events_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_refuse_change();
--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION audit_events_refuse_change();
