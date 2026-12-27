CREATE TABLE "payment_refund_clashes" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"payment_id" uuid NOT NULL,
	"e2e_id" text NOT NULL,
	"bank_refund_id" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"live_refunds_cents" bigint NOT NULL,
	"detected_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_refund_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_refund_clashes_amount_positive" CHECK ("payment_refund_clashes"."amount_cents" > 0 and "payment_refund_clashes"."live_refunds_cents" >= 0),
	CONSTRAINT "payment_refund_clashes_resolved" CHECK (("payment_refund_clashes"."resolved_at" is null) = ("payment_refund_clashes"."resolved_refund_id" is null))
);
--> statement-breakpoint
DROP INDEX "payment_refunds_bank_refund_key";--> statement-breakpoint
ALTER TABLE "payment_refund_clashes" ADD CONSTRAINT "payment_refund_clashes_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_refund_clashes" ADD CONSTRAINT "payment_refund_clashes_resolved_refund_id_payment_refunds_id_fk" FOREIGN KEY ("resolved_refund_id") REFERENCES "public"."payment_refunds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_refund_clashes_bank_refund_key" ON "payment_refund_clashes" USING btree ("payment_id","bank_refund_id");--> statement-breakpoint
CREATE INDEX "payment_refund_clashes_open_idx" ON "payment_refund_clashes" USING btree ("payment_id") WHERE "payment_refund_clashes"."resolved_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_refunds_bank_refund_key" ON "payment_refunds" USING btree ("payment_id","bank_refund_id");
--> statement-breakpoint
-- S1d: a devolução that does not fit its Pix waits here. Read by those who see payments (the owner,
-- the manager, the accountant, the server); written by the server alone, never removed.
ALTER TABLE payment_refund_clashes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payment_refund_clashes_read ON payment_refund_clashes FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system'));
--> statement-breakpoint
CREATE POLICY payment_refund_clashes_write ON payment_refund_clashes FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (app_scope_in('system'));
--> statement-breakpoint
REVOKE DELETE ON payment_refund_clashes FROM casaprumo_app;
