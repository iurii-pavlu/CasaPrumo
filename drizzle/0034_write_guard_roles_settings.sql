-- S5 of the money-path review (docs/reviews/money-path-b.md, B-47): the whole money path trusts
-- `users.role` and `users.status` ("the active owner"), and `settings` holds the opening cash, the
-- quote rules, the travel fees and the company's legal data. The services check the person; this
-- is the second lock in the database, like the partner terms of migration 0026: a transaction
-- scoped as anyone but the owner or the server cannot write them.
--
-- Without a scope (migrations, the seed, the console commands owner:create, auth:set-password,
-- starting-data, the owner's own SQL) nothing is checked, as for every row-level rule here. A scope
-- that says "owner" must name a person who is an active owner in `users`, so a scope set by
-- mistake for someone else does not pass as the owner.

CREATE OR REPLACE FUNCTION app_scope_is_owner() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(app_scope_role() = 'owner', false)
     AND EXISTS (
       SELECT 1 FROM users u
       WHERE u.id = app_scope_user() AND u.role = 'owner' AND u.status = 'active'
     )
$$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_scope_is_owner() TO casaprumo_app;
--> statement-breakpoint
-- users: a person is added or given a role only by the owner; nobody becomes or stops being an
-- owner from a scoped transaction (the first owner comes from the console, B-45), and an owner's
-- status is not changed from one either (the panel never deactivates an owner).
CREATE OR REPLACE FUNCTION users_role_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF app_scope_role() IS NULL OR app_scope_role() = 'system' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.role = 'owner' THEN
      RAISE EXCEPTION 'an owner is made only from the server console' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT app_scope_is_owner() THEN
      RAISE EXCEPTION 'people are added by the owner only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    IF OLD.role = 'owner' OR NEW.role = 'owner' THEN
      RAISE EXCEPTION 'the owner role is changed only from the server console' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT app_scope_is_owner() THEN
      RAISE EXCEPTION 'roles are changed by the owner only' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF OLD.role = 'owner' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'an owner''s status is changed only from the server console' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER users_role_guard
  BEFORE INSERT OR UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION users_role_guard();
--> statement-breakpoint
-- settings: every row is the owner's (Settings is the owner's, ADR 0010) or the server's.
CREATE OR REPLACE FUNCTION settings_owner_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF app_scope_role() IS NULL OR app_scope_role() = 'system' OR app_scope_is_owner() THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  RAISE EXCEPTION 'settings are changed by the owner only' USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER settings_owner_only
  BEFORE INSERT OR UPDATE OR DELETE ON settings
  FOR EACH ROW EXECUTE FUNCTION settings_owner_only();
