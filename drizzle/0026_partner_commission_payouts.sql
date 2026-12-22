ALTER TABLE "partner_commissions" ADD COLUMN "ledger_entry_id" uuid;--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_ledger_entry_id_ledger_entries_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."ledger_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "partner_commissions_ledger_idx" ON "partner_commissions" USING btree ("ledger_entry_id");--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_paid_ledger" CHECK (("partner_commissions"."status" = 'paid') = ("partner_commissions"."ledger_entry_id" is not null));--> statement-breakpoint
-- Partner terms (commission, B2B prices, contract day) are the owner's (B-42). The app checks it;
-- this is the second lock: a transaction scoped as anyone but the owner or the server cannot set
-- or change them. Without a scope (migrations, seed, the owner's own SQL) nothing is checked.
CREATE OR REPLACE FUNCTION partners_terms_owner_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF app_scope_role() IS NULL OR app_scope_role() IN ('owner', 'system') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.commission_bp <> 0 OR NEW.b2b_prices OR NEW.contract_since IS NOT NULL THEN
      RAISE EXCEPTION 'partner terms are set by the owner only' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW.commission_bp IS DISTINCT FROM OLD.commission_bp
     OR NEW.b2b_prices IS DISTINCT FROM OLD.b2b_prices
     OR NEW.contract_since IS DISTINCT FROM OLD.contract_since THEN
    RAISE EXCEPTION 'partner terms are changed by the owner only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER partners_terms_owner_only
  BEFORE INSERT OR UPDATE ON partners
  FOR EACH ROW EXECUTE FUNCTION partners_terms_owner_only();
