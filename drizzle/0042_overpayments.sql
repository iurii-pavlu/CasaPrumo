CREATE TYPE "public"."overpayment_kind" AS ENUM('installer', 'partner');--> statement-breakpoint
CREATE TYPE "public"."overpayment_status" AS ENUM('open', 'withheld', 'waived', 'closed');--> statement-breakpoint
CREATE TABLE "overpayments" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"order_id" uuid NOT NULL,
	"kind" "overpayment_kind" NOT NULL,
	"user_id" uuid,
	"partner_id" uuid,
	"payment_id" uuid NOT NULL,
	"refund_id" uuid,
	"paid_cents" bigint NOT NULL,
	"amount_cents" bigint NOT NULL,
	"status" "overpayment_status" DEFAULT 'open' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "overpayments_share" CHECK (case "overpayments"."kind" when 'installer' then "overpayments"."user_id" is not null and "overpayments"."partner_id" is null
        else "overpayments"."partner_id" is not null and "overpayments"."user_id" is null end),
	CONSTRAINT "overpayments_amount" CHECK ("overpayments"."amount_cents" > 0 and "overpayments"."amount_cents" <= "overpayments"."paid_cents"),
	CONSTRAINT "overpayments_decided" CHECK (("overpayments"."decided_by" is null) = ("overpayments"."decided_at" is null)
        and ("overpayments"."status" not in ('withheld', 'waived') or "overpayments"."decided_by" is not null)
        and ("overpayments"."status" <> 'open' or ("overpayments"."decided_by" is null and "overpayments"."reason" is null))
        and ("overpayments"."status" = 'open' or "overpayments"."reason" is not null)
        and ("overpayments"."reason" is null or length(trim("overpayments"."reason")) between 5 and 300))
);
--> statement-breakpoint
ALTER TABLE "overpayments" ADD CONSTRAINT "overpayments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overpayments" ADD CONSTRAINT "overpayments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overpayments" ADD CONSTRAINT "overpayments_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overpayments" ADD CONSTRAINT "overpayments_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overpayments" ADD CONSTRAINT "overpayments_refund_id_payment_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."payment_refunds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overpayments" ADD CONSTRAINT "overpayments_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "overpayments_live_share" ON "overpayments" USING btree ("order_id","kind",coalesce("user_id", "partner_id")) WHERE "overpayments"."status" in ('open', 'withheld');--> statement-breakpoint
CREATE INDEX "overpayments_status_idx" ON "overpayments" USING btree ("status","created_at");--> statement-breakpoint
-- S1c (docs/plans/s1-refunds.md § "Overpayments"): read by the owner and the accountant, an
-- installer his own (as payout_accruals); written by the owner and the server. Money records are
-- corrected, never removed: the app role gets no DELETE.
ALTER TABLE overpayments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY overpayments_read ON overpayments FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()));
--> statement-breakpoint
CREATE POLICY overpayments_write ON overpayments FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
REVOKE DELETE ON overpayments FROM casaprumo_app;
