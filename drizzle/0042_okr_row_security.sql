-- C-05: row-level security on the OKR tables (docs/plans/phase-c.md §5.3, docs/adr/0011-row-level-security.md).
--
-- Until now only the services stopped a manager or a contractor from changing a sprint, an
-- objective, a key result or a check-in (B-28, B-51b). The policies below repeat the rule in the
-- database, as migration 0013 does for the other tables: a transaction that names nobody, or a role
-- the policy does not know, sees and changes nothing.
--
-- Read: the roles that may open Goals (owner, manager, contractor) and the server; the objectives stay
-- shared between them. `sprints` also the accountant: the Finance calendar shows the sprint's days.
-- Write: the owner and the server ("system"). Check-ins stay history: the app role has no right to
-- change or delete one (migration 0008), whatever the policy says.
--
-- The role lists stand in the policies themselves, not app_scope_is_owner() of migration 0034: that
-- function reads `users`, which an agent's role reading reporting.v_okr_progress may not. The
-- services check that the owner is active.
ALTER TABLE sprints ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY sprints_read ON sprints FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'contractor', 'accountant', 'system'));
--> statement-breakpoint
CREATE POLICY sprints_write ON sprints FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
ALTER TABLE objectives ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY objectives_read ON objectives FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'contractor', 'system'));
--> statement-breakpoint
CREATE POLICY objectives_write ON objectives FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
ALTER TABLE key_results ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY key_results_read ON key_results FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'contractor', 'system'));
--> statement-breakpoint
CREATE POLICY key_results_write ON key_results FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
ALTER TABLE checkins ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY checkins_read ON checkins FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'contractor', 'system'));
--> statement-breakpoint
CREATE POLICY checkins_write ON checkins FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
