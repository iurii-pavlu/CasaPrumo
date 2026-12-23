CREATE TYPE "public"."service_work" AS ENUM('installation', 'washing');--> statement-breakpoint
ALTER TYPE "public"."service_unit" ADD VALUE 'square_meter';--> statement-breakpoint
ALTER TABLE "quotes" DROP CONSTRAINT "quotes_total_sum";--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "minimum_top_up_cents" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "services" ADD COLUMN "work" "service_work" DEFAULT 'installation' NOT NULL;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_minimum_top_up" CHECK ("quotes"."minimum_top_up_cents" >= 0);--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_total_sum" CHECK ("quotes"."total_cents" = "quotes"."subtotal_cents" + "quotes"."modifiers_cents" + "quotes"."minimum_top_up_cents" + "quotes"."travel_fee_cents");