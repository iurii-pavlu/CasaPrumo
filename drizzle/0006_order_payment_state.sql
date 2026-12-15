-- B-05a: an order's status agrees with its money (docs/BACKEND.md §3 invariants 2 and 3, §4.4).
-- Checked at COMMIT by deferred constraint triggers, so the Pix webhook can insert the payment,
-- close the charge and move the order in any order inside one transaction:
--   paid             → confirmed payments >= final_amount_cents, unless the owner override is set;
--   partially_paid   → 0 < confirmed payments < final_amount_cents;
--   awaiting_payment → no confirmed payment yet;
--   an active Pix charge only while the order waits for money (awaiting_payment, partially_paid).
-- Like 0004, the check first locks the order row (FOR NO KEY UPDATE), so two transactions that add
-- payments to one order are checked one after the other and the second sees the first one's rows.
-- SECURITY DEFINER (owner of the tables, fixed search_path): the check must see every payment and
-- charge of the order even when row-level security (B-11) hides some of them from the session's role.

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
  IF o.status = 'paid' AND o.paid_override_by IS NULL AND confirmed < o.final_amount_cents THEN
    RAISE EXCEPTION 'order % is paid but confirmed payments are % of % centavos', p_order, confirmed, o.final_amount_cents
      USING ERRCODE = 'check_violation';
  END IF;
  IF o.status = 'partially_paid' AND NOT (confirmed > 0 AND confirmed < o.final_amount_cents) THEN
    RAISE EXCEPTION 'order % is partially paid but confirmed payments are % of % centavos', p_order, confirmed, o.final_amount_cents
      USING ERRCODE = 'check_violation';
  END IF;
  IF o.status = 'awaiting_payment' AND confirmed > 0 THEN
    RAISE EXCEPTION 'order % awaits payment but has % centavos confirmed', p_order, confirmed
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
CREATE OR REPLACE FUNCTION orders_payment_state_trigger() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM order_payment_state_check(NEW.id);
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- For payments and pix_charges: the order of the row, and the old order when the row moved.
CREATE OR REPLACE FUNCTION order_money_rows_trigger() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM order_payment_state_check(NEW.order_id);
  END IF;
  IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND OLD.order_id IS DISTINCT FROM NEW.order_id) THEN
    PERFORM order_payment_state_check(OLD.order_id);
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER orders_payment_state
  AFTER INSERT OR UPDATE OF status, final_amount_cents, paid_override_by ON orders
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION orders_payment_state_trigger();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER payments_order_state
  AFTER INSERT OR UPDATE OF order_id, status, amount_cents OR DELETE ON payments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION order_money_rows_trigger();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER pix_charges_order_state
  AFTER INSERT OR UPDATE OF order_id, status OR DELETE ON pix_charges
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION order_money_rows_trigger();
--> statement-breakpoint
-- Money records are corrected, never removed: a refund is a reversed payment, a charge is cancelled
-- or expires, a wrong ledger entry is soft-deleted. The app role keeps SELECT, INSERT and UPDATE.
REVOKE DELETE ON payments, pix_charges, ledger_entries FROM casaprumo_app;
