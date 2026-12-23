CREATE TYPE "public"."refund_order_action" AS ENUM('reduce_amount', 'await_payment', 'close_order', 'none');--> statement-breakpoint
CREATE TYPE "public"."refund_source" AS ENUM('bank', 'owner');--> statement-breakpoint
CREATE TABLE "payment_refunds" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"payment_id" uuid NOT NULL,
	"order_id" uuid,
	"amount_cents" bigint NOT NULL,
	"refunded_at" timestamp with time zone NOT NULL,
	"source" "refund_source" NOT NULL,
	"method" "payment_method",
	"bank_refund_id" text,
	"order_action" "refund_order_action",
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"reason" text,
	"recorded_by" uuid,
	"reversed_at" timestamp with time zone,
	"reversed_by" uuid,
	"reversal_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_refunds_amount_positive" CHECK ("payment_refunds"."amount_cents" > 0),
	CONSTRAINT "payment_refunds_source" CHECK (case "payment_refunds"."source"
        when 'bank' then "payment_refunds"."bank_refund_id" is not null and "payment_refunds"."method" is null
        else "payment_refunds"."bank_refund_id" is null and "payment_refunds"."method" is not null and "payment_refunds"."recorded_by" is not null
      end),
	CONSTRAINT "payment_refunds_reversed" CHECK (("payment_refunds"."reversed_at" is null) = ("payment_refunds"."reversed_by" is null)
        and ("payment_refunds"."reversed_at" is null) = ("payment_refunds"."reversal_reason" is null)
        and ("payment_refunds"."reversal_reason" is null or length(trim("payment_refunds"."reversal_reason")) between 5 and 300)
        and ("payment_refunds"."reversed_at" is null or "payment_refunds"."source" = 'owner')),
	CONSTRAINT "payment_refunds_decided" CHECK (("payment_refunds"."decided_by" is null) = ("payment_refunds"."decided_at" is null)
        and ("payment_refunds"."decided_by" is null or "payment_refunds"."order_action" is not null)
        and ("payment_refunds"."decided_by" is null or "payment_refunds"."reason" is not null)
        and ("payment_refunds"."order_action" is null or "payment_refunds"."order_action" = 'none' or "payment_refunds"."decided_by" is not null)
        and ("payment_refunds"."source" = 'bank' or "payment_refunds"."decided_by" is not null)
        and ("payment_refunds"."order_id" is not null or "payment_refunds"."order_action" is not distinct from 'none' or "payment_refunds"."reversed_at" is not null)),
	CONSTRAINT "payment_refunds_reason" CHECK ("payment_refunds"."reason" is null or length(trim("payment_refunds"."reason")) between 5 and 300)
);
--> statement-breakpoint
ALTER TABLE "ledger_entries" DROP CONSTRAINT "ledger_entries_amount_positive";--> statement-breakpoint
DROP INDEX "partner_commissions_top_up_payment";--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD COLUMN "refund_id" uuid;--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD COLUMN "cancelled_by_payment_id" uuid;--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD COLUMN "refund_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "reversed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "reversed_by" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "reversal_reason" text;--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_reversed_by_users_id_fk" FOREIGN KEY ("reversed_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_id_order_key" UNIQUE("id","order_id");--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_payment_fk" FOREIGN KEY ("payment_id","order_id") REFERENCES "public"."payments"("id","order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_refunds_payment_idx" ON "payment_refunds" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "payment_refunds_order_idx" ON "payment_refunds" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_refunds_bank_refund_key" ON "payment_refunds" USING btree ("bank_refund_id");--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_refund_id_payment_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."payment_refunds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_cancelled_by_payment_id_payments_id_fk" FOREIGN KEY ("cancelled_by_payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_refund_id_payment_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."payment_refunds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_reversed_by_users_id_fk" FOREIGN KEY ("reversed_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_entries_refund_key" ON "ledger_entries" USING btree ("refund_id") WHERE "ledger_entries"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "partner_commissions_top_up_payment" ON "partner_commissions" USING btree ("payment_id") WHERE "partner_commissions"."cancelled_by_payment_id" is null;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_amount_positive" CHECK (case when "ledger_entries"."refund_id" is null then "ledger_entries"."amount_cents" > 0
        else "ledger_entries"."amount_cents" < 0 and "ledger_entries"."type" = 'income' and "ledger_entries"."payment_id" is null end);--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_cancelled_by_payment" CHECK ("partner_commissions"."cancelled_by_payment_id" is null or "partner_commissions"."status" = 'cancelled');--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_refund" CHECK ("partner_commissions"."refund_id" is null or "partner_commissions"."kind" = 'correction');--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_reversed" CHECK (("payments"."status" = 'reversed') = ("payments"."reversed_at" is not null)
        and ("payments"."reversed_at" is null) = ("payments"."reversed_by" is null)
        and ("payments"."reversed_at" is null) = ("payments"."reversal_reason" is null)
        and ("payments"."reversal_reason" is null or length(trim("payments"."reversal_reason")) between 5 and 300));
--> statement-breakpoint
-- S1 (docs/plans/s1-refunds.md): an order's money is its received money, confirmed payments less
-- their live refunds (a refund the owner cancelled counts for nothing). The check of migration 0006
-- now counts it, and refunds run it too.
CREATE OR REPLACE FUNCTION order_payment_state_check(p_order uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  o record;
  confirmed bigint;
BEGIN
  IF p_order IS NULL THEN
    RETURN;
  END IF;
  SELECT status, final_amount_cents, paid_override_by INTO o FROM orders WHERE id = p_order FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT coalesce(sum(amount_cents), 0) INTO confirmed
    FROM payments WHERE order_id = p_order AND status = 'confirmed';
  confirmed := confirmed - (SELECT coalesce(sum(r.amount_cents), 0)
    FROM payment_refunds r JOIN payments p ON p.id = r.payment_id
    WHERE r.order_id = p_order AND p.status = 'confirmed' AND r.reversed_at IS NULL);
  IF o.status = 'paid' AND o.paid_override_by IS NULL AND confirmed < o.final_amount_cents THEN
    RAISE EXCEPTION 'order % is paid but received money is % of % centavos', p_order, confirmed, o.final_amount_cents
      USING ERRCODE = 'check_violation';
  END IF;
  IF o.status = 'partially_paid' AND NOT (confirmed > 0 AND confirmed < o.final_amount_cents) THEN
    RAISE EXCEPTION 'order % is partially paid but received money is % of % centavos', p_order, confirmed, o.final_amount_cents
      USING ERRCODE = 'check_violation';
  END IF;
  IF o.status = 'awaiting_payment' AND confirmed > 0 THEN
    RAISE EXCEPTION 'order % awaits payment but has received % centavos', p_order, confirmed
      USING ERRCODE = 'check_violation';
  END IF;
  IF o.status NOT IN ('awaiting_payment', 'partially_paid')
     AND EXISTS (SELECT 1 FROM pix_charges WHERE order_id = p_order AND status = 'active') THEN
    RAISE EXCEPTION 'order % is % but still has an active Pix charge', p_order, o.status
      USING ERRCODE = 'check_violation';
  END IF;
END
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION order_payment_state_check(uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER payment_refunds_order_state
  AFTER INSERT OR UPDATE OF order_id, amount_cents, reversed_at OR DELETE ON payment_refunds
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION order_money_rows_trigger();
--> statement-breakpoint
-- A payment's live refunds never exceed it, and only a confirmed payment has live refunds: a payment
-- with refunds cannot be cancelled as a mistake (its refunds are cancelled first). Checked at COMMIT,
-- under the payment's row lock, so two refunds of one payment are checked one after the other.
CREATE OR REPLACE FUNCTION payment_refunds_check(p_payment uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  p record;
  refunded bigint;
BEGIN
  IF p_payment IS NULL THEN
    RETURN;
  END IF;
  SELECT status, amount_cents INTO p FROM payments WHERE id = p_payment FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT coalesce(sum(amount_cents), 0) INTO refunded FROM payment_refunds
    WHERE payment_id = p_payment AND reversed_at IS NULL;
  IF refunded > 0 AND p.status <> 'confirmed' THEN
    RAISE EXCEPTION 'payment % is % but has % centavos of refunds', p_payment, p.status, refunded
      USING ERRCODE = 'check_violation';
  END IF;
  IF refunded > p.amount_cents THEN
    RAISE EXCEPTION 'payment % of % centavos has % centavos of refunds', p_payment, p.amount_cents, refunded
      USING ERRCODE = 'check_violation';
  END IF;
END
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION payment_refunds_check(uuid) FROM PUBLIC;
--> statement-breakpoint
-- Like the money triggers of 0006 (see 0013): runs as the owner of the tables; only the triggers call
-- the check, never the app.
CREATE OR REPLACE FUNCTION payment_refunds_rows_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'payments' THEN
    PERFORM payment_refunds_check(NEW.id);
  ELSE
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      PERFORM payment_refunds_check(NEW.payment_id);
    END IF;
    IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND OLD.payment_id IS DISTINCT FROM NEW.payment_id) THEN
      PERFORM payment_refunds_check(OLD.payment_id);
    END IF;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER payment_refunds_limit
  AFTER INSERT OR UPDATE OF payment_id, amount_cents, reversed_at OR DELETE ON payment_refunds
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payment_refunds_rows_trigger();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER payments_refunds_limit
  AFTER UPDATE OF status, amount_cents ON payments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payment_refunds_rows_trigger();
--> statement-breakpoint
-- Refunds: read exactly as payments are (an order's received money is its payments less their
-- refunds, so whoever sees the payments must see the refunds; a refund of a Pix on no order is seen
-- by those who see that Pix), written by the owner and the server.
-- Money records are corrected, never removed: the app role gets no DELETE.
ALTER TABLE payment_refunds ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payment_refunds_read ON payment_refunds FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM orders o WHERE o.id = payment_refunds.order_id)));
--> statement-breakpoint
CREATE POLICY payment_refunds_write ON payment_refunds FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
REVOKE DELETE ON payment_refunds FROM casaprumo_app;
