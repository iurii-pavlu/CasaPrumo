-- S5b of the money-path review (B-47), after S5 (migration 0032): a write with no scope at all
-- no longer passes when it comes from the app's own logins (the web app, the worker, the console
-- commands on the server, all members of casaprumo_app). Every service that writes these rows
-- marks its transaction: the owner's scope, or `system` for the server and the console commands.
-- An unmarked write is a mistake (a forgotten scope) and now fails instead of passing as the
-- server.
--
-- The tables' owner (migrations, the seed, the owner's own SQL on the server) is not checked, as
-- for every row-level rule here.
--
-- users: an unmarked write may not add a person or change a role or a status. Other columns stay
-- open (last sign-in, the 2FA flag, e-mail verified): sign-in writes them, partly through Better
-- Auth outside our transactions, and they grant nothing.

CREATE OR REPLACE FUNCTION app_write_unmarked(rel oid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT app_scope_role() IS NULL
     AND current_user <> (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = rel)
$$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_write_unmarked(oid) TO casaprumo_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION users_role_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF app_write_unmarked(TG_RELID) THEN
    IF TG_OP = 'INSERT' OR NEW.role IS DISTINCT FROM OLD.role OR NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'people, roles and statuses are written only in a marked transaction (owner or system)'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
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
CREATE OR REPLACE FUNCTION settings_owner_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF app_write_unmarked(TG_RELID) THEN
    RAISE EXCEPTION 'settings are written only in a marked transaction (owner or system)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF app_scope_role() IS NULL OR app_scope_role() = 'system' OR app_scope_is_owner() THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  RAISE EXCEPTION 'settings are changed by the owner only' USING ERRCODE = 'insufficient_privilege';
END;
$$;
