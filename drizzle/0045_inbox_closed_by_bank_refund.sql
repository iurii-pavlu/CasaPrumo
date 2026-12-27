ALTER TABLE "unmatched_payments" DROP CONSTRAINT "unmatched_payments_resolved";--> statement-breakpoint
ALTER TABLE "unmatched_payments" ADD COLUMN "resolved_refund_id" uuid;--> statement-breakpoint
ALTER TABLE "unmatched_payments" ADD CONSTRAINT "unmatched_payments_resolved_refund_id_payment_refunds_id_fk" FOREIGN KEY ("resolved_refund_id") REFERENCES "public"."payment_refunds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unmatched_payments" ADD CONSTRAINT "unmatched_payments_resolved" CHECK (case when "unmatched_payments"."resolved_at" is null then "unmatched_payments"."resolved_by" is null and "unmatched_payments"."resolved_refund_id" is null
               else ("unmatched_payments"."resolved_by" is null) <> ("unmatched_payments"."resolved_refund_id" is null) end);--> statement-breakpoint
-- S1d-4: the server closes an inbox Pix with no person only for the bank's own live refund of that
-- same Pix. Checked at commit, as the owner of the tables (like the money triggers of 0033).
CREATE OR REPLACE FUNCTION unmatched_payments_refund_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  IF NEW.resolved_refund_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT payment_id, source, reversed_at INTO r FROM payment_refunds WHERE id = NEW.resolved_refund_id;
  IF NOT FOUND OR r.payment_id <> NEW.payment_id OR r.source <> 'bank' OR r.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'unmatched Pix % may be closed by the server only for a live bank refund of its own payment',
      NEW.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION unmatched_payments_refund_check() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER unmatched_payments_refund
  AFTER INSERT OR UPDATE OF payment_id, resolved_refund_id ON unmatched_payments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION unmatched_payments_refund_check();
