CREATE TABLE "payout_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"payout_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"overpayment_id" uuid NOT NULL,
	"amount_cents" bigint NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payout_adjustments_amount" CHECK ("payout_adjustments"."amount_cents" <> 0),
	CONSTRAINT "payout_adjustments_reason" CHECK (length(trim("payout_adjustments"."reason")) between 5 and 300)
);
--> statement-breakpoint
DROP INDEX "overpayments_live_share";--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD COLUMN "overpayment_id" uuid;--> statement-breakpoint
ALTER TABLE "payout_adjustments" ADD CONSTRAINT "payout_adjustments_overpayment_id_overpayments_id_fk" FOREIGN KEY ("overpayment_id") REFERENCES "public"."overpayments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_adjustments" ADD CONSTRAINT "payout_adjustments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_adjustments" ADD CONSTRAINT "payout_adjustments_payout_fk" FOREIGN KEY ("payout_id","user_id") REFERENCES "public"."payouts"("id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payout_adjustments_payout_idx" ON "payout_adjustments" USING btree ("payout_id");--> statement-breakpoint
CREATE INDEX "payout_adjustments_overpayment_idx" ON "payout_adjustments" USING btree ("overpayment_id");--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_overpayment_id_overpayments_id_fk" FOREIGN KEY ("overpayment_id") REFERENCES "public"."overpayments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "overpayments_live_share" ON "overpayments" USING btree ("order_id","kind",coalesce("user_id", "partner_id")) WHERE "overpayments"."status" = 'open';--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_overpayment" CHECK ("partner_commissions"."overpayment_id" is null or ("partner_commissions"."kind" = 'correction' and "partner_commissions"."refund_id" is null));--> statement-breakpoint
-- S1c-2: payout adjustments are read and written as payout accruals (the owner and the
-- accountant read, an installer his own; the owner and the server write), never deleted.
ALTER TABLE payout_adjustments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payout_adjustments_read ON payout_adjustments FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()));
--> statement-breakpoint
CREATE POLICY payout_adjustments_write ON payout_adjustments FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
REVOKE DELETE ON payout_adjustments FROM casaprumo_app;
