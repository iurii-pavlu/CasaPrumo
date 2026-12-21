CREATE TYPE "public"."commission_kind" AS ENUM('accrual', 'correction');--> statement-breakpoint
ALTER TABLE "partner_commissions" DROP CONSTRAINT "partner_commissions_amount";--> statement-breakpoint
DROP INDEX "partner_commissions_one_per_order";--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD COLUMN "kind" "commission_kind" DEFAULT 'accrual' NOT NULL;--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD COLUMN "reason" text;--> statement-breakpoint
CREATE UNIQUE INDEX "partner_commissions_one_per_order" ON "partner_commissions" USING btree ("order_id") WHERE "partner_commissions"."status" <> 'cancelled' and "partner_commissions"."kind" = 'accrual';--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_amount" CHECK (case when "partner_commissions"."kind" = 'accrual' then "partner_commissions"."amount_cents" >= 0 and "partner_commissions"."reason" is null
               else "partner_commissions"."amount_cents" <> 0 and "partner_commissions"."reason" is not null end);