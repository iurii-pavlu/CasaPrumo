ALTER TABLE "client_erasures" ADD COLUMN "offsite_erased_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "client_erasures" ADD COLUMN "offsite_files_erased" integer;--> statement-breakpoint
ALTER TABLE "client_erasures" ADD CONSTRAINT "client_erasures_offsite" CHECK (("client_erasures"."offsite_erased_at" is null) = ("client_erasures"."offsite_files_erased" is null)
        and coalesce("client_erasures"."offsite_files_erased", 0) >= 0);--> statement-breakpoint
-- C-30b (docs/LGPD.md «Backups»): the worker marks an erasure done offsite once the client is on the
-- list outside the database and the offsite copies of the files are deleted. Nothing else changes.
GRANT UPDATE (offsite_erased_at, offsite_files_erased) ON client_erasures TO casaprumo_app;
