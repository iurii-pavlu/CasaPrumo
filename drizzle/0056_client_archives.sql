CREATE TABLE "client_archive_openings" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"client_id" uuid NOT NULL,
	"opened_by" uuid NOT NULL,
	"reason" text NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_archive_openings_reason" CHECK ("client_archive_openings"."reason" in ('claim', 'payment', 'authority', 'client_request'))
);
--> statement-breakpoint
CREATE TABLE "client_archives" (
	"client_id" uuid PRIMARY KEY NOT NULL,
	"erased_at" timestamp with time zone NOT NULL,
	"keep_until" timestamp with time zone NOT NULL,
	"messages" integer,
	"photos" integer,
	"destroyed_at" timestamp with time zone,
	CONSTRAINT "client_archives_five_years" CHECK ("client_archives"."keep_until" = (("client_archives"."erased_at" at time zone 'UTC') + interval '5 years') at time zone 'UTC'),
	CONSTRAINT "client_archives_destroyed" CHECK ("client_archives"."destroyed_at" is null or "client_archives"."destroyed_at" >= "client_archives"."keep_until"),
	CONSTRAINT "client_archives_counts" CHECK (coalesce("client_archives"."messages", 0) >= 0 and coalesce("client_archives"."photos", 0) >= 0)
);
--> statement-breakpoint
ALTER TABLE "client_archive_openings" ADD CONSTRAINT "client_archive_openings_client_id_client_archives_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."client_archives"("client_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_archive_openings" ADD CONSTRAINT "client_archive_openings_opened_by_users_id_fk" FOREIGN KEY ("opened_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_archives" ADD CONSTRAINT "client_archives_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "client_archive_openings_client_idx" ON "client_archive_openings" USING btree ("client_id","opened_at");--> statement-breakpoint
CREATE INDEX "client_archives_due_idx" ON "client_archives" USING btree ("keep_until") WHERE "client_archives"."destroyed_at" is null;--> statement-breakpoint
-- C-30c (docs/LGPD.md «Archive», docs/adr/0016-client-erasure.md part 3): the photos of an erased
-- client's visits and the messages sent to them are kept five years in a closed archive, for a claim.
-- They are in the file storage, sealed; no table holds a word of them. What is here: that there is an
-- archive, until when, and who opened it and why.
--
-- 1. An archive belongs to an erasure and counts from it: no row for a live client, no other day.
CREATE OR REPLACE FUNCTION client_archives_of_erased() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM clients WHERE id = NEW.client_id AND deleted_at = NEW.erased_at) THEN
    RAISE EXCEPTION 'an archive is made only with the erasure of its client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER client_archives_of_erased
  BEFORE INSERT ON client_archives
  FOR EACH ROW EXECUTE FUNCTION client_archives_of_erased();
--> statement-breakpoint
-- 2. The app adds the row when the owner erases, and marks the photos in and the archive gone. The
-- days, the client and the row itself are never changed or deleted.
REVOKE UPDATE, DELETE, TRUNCATE ON client_archives FROM casaprumo_app;
--> statement-breakpoint
GRANT UPDATE (photos, destroyed_at) ON client_archives TO casaprumo_app;
--> statement-breakpoint
ALTER TABLE client_archives ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY client_archives_read ON client_archives FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'system'));
--> statement-breakpoint
CREATE POLICY client_archives_write ON client_archives FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
-- 3. An opening is written only by the function below, never by the app's login itself.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON client_archive_openings FROM casaprumo_app;
--> statement-breakpoint
ALTER TABLE client_archive_openings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY client_archive_openings_read ON client_archive_openings FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'system'));
--> statement-breakpoint
CREATE POLICY client_archive_openings_write ON client_archive_openings FOR ALL TO casaprumo_app
  USING (false)
  WITH CHECK (false);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION open_client_archive(p_client uuid, p_reason text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  opening uuid;
BEGIN
  IF NOT app_scope_is_owner() THEN
    RAISE EXCEPTION 'a client archive is opened by the owner only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM client_archives WHERE client_id = p_client AND destroyed_at IS NULL AND keep_until > now()
  ) THEN
    RAISE EXCEPTION 'there is no such client archive' USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO client_archive_openings (client_id, opened_by, reason)
  VALUES (p_client, app_scope_user(), p_reason)
  RETURNING id INTO opening;
  RETURN opening;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION open_client_archive(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION open_client_archive(uuid, text) TO casaprumo_app;
