-- B-04: the installers of one order share at most 100% of the installer pay (docs/BACKEND.md §2
-- `order_installers.share_bp`, §4.5). A deferred constraint trigger, so a service can move shares
-- between two installers inside one transaction; the sum is checked at COMMIT.
-- The check locks the order row first (FOR NO KEY UPDATE, which does not wait on the KEY SHARE
-- locks that the foreign keys take), so two transactions adding installers to one order check
-- one after the other and the second sees the first one's rows (READ COMMITTED).

CREATE OR REPLACE FUNCTION order_installers_check_shares() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  total bigint;
BEGIN
  PERFORM 1 FROM orders WHERE id = NEW.order_id FOR NO KEY UPDATE;
  SELECT coalesce(sum(share_bp), 0) INTO total FROM order_installers WHERE order_id = NEW.order_id;
  IF total > 10000 THEN
    RAISE EXCEPTION 'installer shares of order % add up to % bp, more than 10000', NEW.order_id, total
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER order_installers_shares_max
  AFTER INSERT OR UPDATE OF order_id, share_bp ON order_installers
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION order_installers_check_shares();
