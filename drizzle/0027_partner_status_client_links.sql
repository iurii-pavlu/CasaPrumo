-- B-42c: a partner's status and which partner a client came from decide whether an order earns a
-- commission (B-42a), so both are the owner's, like the terms (0026). The app checks it; this is the
-- second lock: a transaction scoped as anyone but the owner or the server cannot change them. A
-- partner added by anyone else starts as a prospect; a client added by anyone else has no partner.
-- Without a scope (migrations, seed, the owner's own SQL) nothing is checked.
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
    IF NEW.status <> 'prospect' THEN
      RAISE EXCEPTION 'a new partner is a prospect unless the owner adds it' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW.commission_bp IS DISTINCT FROM OLD.commission_bp
     OR NEW.b2b_prices IS DISTINCT FROM OLD.b2b_prices
     OR NEW.contract_since IS DISTINCT FROM OLD.contract_since THEN
    RAISE EXCEPTION 'partner terms are changed by the owner only' USING ERRCODE = 'insufficient_privilege';
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'a partner''s status is changed by the owner only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION clients_partner_owner_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF app_scope_role() IS NULL OR app_scope_role() IN ('owner', 'system') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.partner_id IS NOT NULL THEN
      RAISE EXCEPTION 'a client is linked to a partner by the owner only' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW.partner_id IS DISTINCT FROM OLD.partner_id THEN
    RAISE EXCEPTION 'a client is linked to a partner by the owner only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER clients_partner_owner_only
  BEFORE INSERT OR UPDATE ON clients
  FOR EACH ROW EXECUTE FUNCTION clients_partner_owner_only();
