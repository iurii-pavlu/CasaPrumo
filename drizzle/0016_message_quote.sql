ALTER TABLE "message_queue" ADD COLUMN "quote_id" uuid;--> statement-breakpoint
ALTER TABLE "message_queue" ADD CONSTRAINT "message_queue_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_queue_quote_idx" ON "message_queue" USING btree ("quote_id");