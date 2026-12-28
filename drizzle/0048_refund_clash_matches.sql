CREATE TABLE "payment_refund_clash_matches" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"clash_id" uuid NOT NULL,
	"refund_id" uuid NOT NULL,
	"amount_cents" bigint NOT NULL,
	"matched_by" uuid NOT NULL,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_refund_clash_matches_amount_positive" CHECK ("payment_refund_clash_matches"."amount_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "payment_refund_clashes" ADD COLUMN "bank_refunded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_refund_clash_matches" ADD CONSTRAINT "payment_refund_clash_matches_clash_id_payment_refund_clashes_id_fk" FOREIGN KEY ("clash_id") REFERENCES "public"."payment_refund_clashes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_refund_clash_matches" ADD CONSTRAINT "payment_refund_clash_matches_refund_id_payment_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."payment_refunds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_refund_clash_matches" ADD CONSTRAINT "payment_refund_clash_matches_matched_by_users_id_fk" FOREIGN KEY ("matched_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_refund_clash_matches_clash_idx" ON "payment_refund_clash_matches" USING btree ("clash_id");--> statement-breakpoint
CREATE INDEX "payment_refund_clash_matches_refund_idx" ON "payment_refund_clash_matches" USING btree ("refund_id") WHERE "payment_refund_clash_matches"."released_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_refund_clash_matches_live_key" ON "payment_refund_clash_matches" USING btree ("clash_id","refund_id") WHERE "payment_refund_clash_matches"."released_at" is null;--> statement-breakpoint
-- S1d-6: the owner's word that a bank refund kept as a clash is money they typed. Read by those who see
-- payments (the owner, the manager, the accountant, the server); written by the server alone, never removed.
ALTER TABLE payment_refund_clash_matches ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payment_refund_clash_matches_read ON payment_refund_clash_matches FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system'));
--> statement-breakpoint
CREATE POLICY payment_refund_clash_matches_write ON payment_refund_clash_matches FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (app_scope_in('system'));
--> statement-breakpoint
REVOKE DELETE ON payment_refund_clash_matches FROM casaprumo_app;
--> statement-breakpoint
-- A live match ties a clash to a live refund the owner typed on the same payment, and never takes more
-- of the typed refund, or of the devolução, than there is. Checked at commit, as the owner of the tables.
CREATE OR REPLACE FUNCTION payment_refund_clash_matches_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c record;
  r record;
  taken bigint;
BEGIN
  -- Deferred: the row as it stands at commit (a match released later in the same transaction is done).
  IF NOT EXISTS (SELECT 1 FROM payment_refund_clash_matches WHERE id = NEW.id AND released_at IS NULL) THEN
    RETURN NULL;
  END IF;
  SELECT payment_id, amount_cents INTO c FROM payment_refund_clashes WHERE id = NEW.clash_id;
  SELECT payment_id, amount_cents, source, reversed_at INTO r FROM payment_refunds WHERE id = NEW.refund_id;
  IF r.payment_id <> c.payment_id OR r.source <> 'owner' OR r.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'clash match % ties a bank refund to a refund that is not a live typed refund of its payment',
      NEW.id USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(amount_cents), 0) INTO taken FROM payment_refund_clash_matches
    WHERE refund_id = NEW.refund_id AND released_at IS NULL;
  IF taken > r.amount_cents THEN
    RAISE EXCEPTION 'typed refund % is matched to more than its amount', NEW.refund_id
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(amount_cents), 0) INTO taken FROM payment_refund_clash_matches
    WHERE clash_id = NEW.clash_id AND released_at IS NULL;
  IF taken > c.amount_cents THEN
    RAISE EXCEPTION 'bank refund clash % is matched to more than its amount', NEW.clash_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION payment_refund_clash_matches_check() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER payment_refund_clash_matches_check
  AFTER INSERT OR UPDATE ON payment_refund_clash_matches
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payment_refund_clash_matches_check();
--> statement-breakpoint
-- Clashes matched to a typed refund before this table (S1d-5) get their row: the whole devolução.
INSERT INTO payment_refund_clash_matches (clash_id, refund_id, amount_cents, matched_by)
SELECT c.id, r.id, c.amount_cents, r.recorded_by
FROM payment_refund_clashes c
JOIN payment_refunds r ON r.id = c.resolved_refund_id
WHERE r.source = 'owner';
