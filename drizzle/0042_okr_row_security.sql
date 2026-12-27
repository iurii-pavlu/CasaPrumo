-- C-05: row-level security on the OKR tables (docs/plans/phase-c.md §5.3, docs/adr/0011-row-level-security.md).
--
-- Until now only the services stopped a manager or a contractor from changing a sprint, an
-- objective, a key result or a check-in (B-28, B-51b). The policies below repeat the rule in the
-- database, as migration 0013 does for the other tables: a transaction that names nobody, or a role
-- the policy does not know, sees and changes nothing.
--
-- Read: the roles that may open Goals (owner, manager, contractor) and the server; the objectives stay
-- shared between them. `sprints` also the accountant: the Finance calendar shows the sprint's days.
-- Write: the server ("system") and the owner, who must be an active owner in `users`
-- (app_scope_is_owner(), migration 0034), as the services check.
--
-- One policy per command here, not the FOR ALL of 0013: a FOR ALL policy is weighed on reads too, and
-- app_scope_is_owner() reads `users`, which an agent's role reading reporting.v_okr_progress may not.
-- Check-ins are history: they have no policy to change or delete one, and the app role has no right
-- to (migration 0008).
ALTER TABLE sprints ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY sprints_read ON sprints FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'contractor', 'accountant', 'system'));
--> statement-breakpoint
CREATE POLICY sprints_insert ON sprints FOR INSERT TO casaprumo_app
  WITH CHECK (app_scope_in('system') OR app_scope_is_owner());
--> statement-breakpoint
CREATE POLICY sprints_update ON sprints FOR UPDATE TO casaprumo_app
  USING (app_scope_in('system') OR app_scope_is_owner())
  WITH CHECK (app_scope_in('system') OR app_scope_is_owner());
--> statement-breakpoint
CREATE POLICY sprints_delete ON sprints FOR DELETE TO casaprumo_app
  USING (app_scope_in('system') OR app_scope_is_owner());
--> statement-breakpoint
ALTER TABLE objectives ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY objectives_read ON objectives FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'contractor', 'system'));
--> statement-breakpoint
CREATE POLICY objectives_insert ON objectives FOR INSERT TO casaprumo_app
  WITH CHECK (app_scope_in('system') OR app_scope_is_owner());
--> statement-breakpoint
CREATE POLICY objectives_update ON objectives FOR UPDATE TO casaprumo_app
  USING (app_scope_in('system') OR app_scope_is_owner())
  WITH CHECK (app_scope_in('system') OR app_scope_is_owner());
--> statement-breakpoint
CREATE POLICY objectives_delete ON objectives FOR DELETE TO casaprumo_app
  USING (app_scope_in('system') OR app_scope_is_owner());
--> statement-breakpoint
ALTER TABLE key_results ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY key_results_read ON key_results FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'contractor', 'system'));
--> statement-breakpoint
CREATE POLICY key_results_insert ON key_results FOR INSERT TO casaprumo_app
  WITH CHECK (app_scope_in('system') OR app_scope_is_owner());
--> statement-breakpoint
CREATE POLICY key_results_update ON key_results FOR UPDATE TO casaprumo_app
  USING (app_scope_in('system') OR app_scope_is_owner())
  WITH CHECK (app_scope_in('system') OR app_scope_is_owner());
--> statement-breakpoint
CREATE POLICY key_results_delete ON key_results FOR DELETE TO casaprumo_app
  USING (app_scope_in('system') OR app_scope_is_owner());
--> statement-breakpoint
ALTER TABLE checkins ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY checkins_read ON checkins FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'contractor', 'system'));
--> statement-breakpoint
CREATE POLICY checkins_insert ON checkins FOR INSERT TO casaprumo_app
  WITH CHECK (app_scope_in('system') OR app_scope_is_owner());
