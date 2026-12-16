ALTER TABLE "quotes" ADD COLUMN "client_message" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "follow_up" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_client_message" CHECK ("quotes"."client_message" is null or length(trim("quotes"."client_message")) between 1 and 1000);