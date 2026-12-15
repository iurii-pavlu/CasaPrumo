-- B-11: what a contractor does (ads, content or both). Social opens to a content contractor
-- (own posts, A-34b); every other role keeps the list empty.
CREATE TYPE "public"."contractor_work" AS ENUM('ads', 'content');--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "contractor_work" "contractor_work"[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_contractor_work_role" CHECK ("users"."role" = 'contractor' or cardinality("users"."contractor_work") = 0);