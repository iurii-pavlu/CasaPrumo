CREATE TYPE "public"."service_work" AS ENUM('installation', 'washing');--> statement-breakpoint
ALTER TYPE "public"."service_unit" ADD VALUE 'square_meter';--> statement-breakpoint
ALTER TABLE "services" ADD COLUMN "work" "service_work" DEFAULT 'installation' NOT NULL;