-- B-11: row-level security (docs/BACKEND.md §1 invariant 6, §7; docs/adr/0011-row-level-security.md).
--
-- The app names the person behind every transaction (src/server/access/rows.ts, `withRowScope`):
--   set_config('casaprumo.scope_role', <owner|manager|installer|contractor|accountant|system>, true)
--   set_config('casaprumo.scope_user', <users.id, or '' for system>, true)
-- Both are transaction-local, so a pooled connection forgets them at COMMIT or ROLLBACK.
-- The policies below apply to the app role casaprumo_app (and to every role that is not the
-- owner of the tables or a superuser: migrations, the seed and admin scripts are not limited).
-- A transaction that names nobody sees and changes no row of these tables: fail closed.
--
-- Staff (owner, manager, accountant, system) see whole tables; which modules each opens is the
-- role matrix (B-10). Money books are owner and accountant only, client conversations owner and
-- manager only. An installer sees own jobs and the orders, clients, charges and payouts behind
-- them; a contractor sees own tasks and no client, order or money row (own campaign figures come
-- as aggregates through the agent views of B-41a, which run with the requester's scope).

CREATE OR REPLACE FUNCTION app_scope_role() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('casaprumo.scope_role', true), '')
$$;
--> statement-breakpoint
-- A malformed id raises an error rather than matching nothing silently.
CREATE OR REPLACE FUNCTION app_scope_user() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('casaprumo.scope_user', true), '')::uuid
$$;
--> statement-breakpoint
-- True when the transaction names one of `roles`; NULL (no scope) counts as false.
CREATE OR REPLACE FUNCTION app_scope_in(VARIADIC roles text[]) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(app_scope_role() = ANY (roles), false)
$$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_scope_role(), app_scope_user(), app_scope_in(text[]) TO casaprumo_app;
--> statement-breakpoint
-- The installer-share check of migration 0004 must add up every installer of the order, also
-- when row-level security hides the other installers from the session (as 0006 already does).
CREATE OR REPLACE FUNCTION order_installers_check_shares() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
-- Clients: staff; an installer only the clients of own orders (name and address for the visit).
ALTER TABLE clients ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY clients_scope ON clients FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM orders o WHERE o.client_id = clients.id)))
  WITH CHECK (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM orders o WHERE o.client_id = clients.id)));
--> statement-breakpoint
-- Leads: staff only.
ALTER TABLE leads ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY leads_scope ON leads FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'accountant', 'system'));
--> statement-breakpoint
-- Partners: staff only.
ALTER TABLE partners ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY partners_scope ON partners FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'accountant', 'system'));
--> statement-breakpoint
-- Orders: staff; an installer only the orders they are on.
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY orders_scope ON orders FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM order_installers oi WHERE oi.order_id = orders.id AND oi.user_id = app_scope_user())))
  WITH CHECK (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM order_installers oi WHERE oi.order_id = orders.id AND oi.user_id = app_scope_user())));
--> statement-breakpoint
-- Installers of an order: staff; an installer only own rows.
ALTER TABLE order_installers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY order_installers_scope ON order_installers FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()))
  WITH CHECK (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()));
--> statement-breakpoint
-- Jobs: staff; an installer only own jobs (BACKEND §13: cannot see another installer's job).
ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY jobs_scope ON jobs FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND installer_id = app_scope_user()))
  WITH CHECK (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND installer_id = app_scope_user()));
--> statement-breakpoint
-- Quotes: staff only.
ALTER TABLE quotes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY quotes_scope ON quotes FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'accountant', 'system'));
--> statement-breakpoint
-- Quote lines: staff only.
ALTER TABLE quote_items ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY quote_items_scope ON quote_items FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'accountant', 'system'));
--> statement-breakpoint
-- Pix charges: staff; an installer those of own orders (the QR on the phone, B-23).
ALTER TABLE pix_charges ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY pix_charges_scope ON pix_charges FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM orders o WHERE o.id = pix_charges.order_id)))
  WITH CHECK (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM orders o WHERE o.id = pix_charges.order_id)));
--> statement-breakpoint
-- Payments: staff; an installer those of own orders (paid screen).
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payments_scope ON payments FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM orders o WHERE o.id = payments.order_id)))
  WITH CHECK (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM orders o WHERE o.id = payments.order_id)));
--> statement-breakpoint
-- Unmatched Pix: owner and accountant.
ALTER TABLE unmatched_payments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY unmatched_payments_scope ON unmatched_payments FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'accountant', 'system'))
  WITH CHECK (app_scope_in('owner', 'accountant', 'system'));
--> statement-breakpoint
-- Ledger: owner and accountant (the manager sees no P&L, PLANNER_DEV §4).
ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ledger_entries_scope ON ledger_entries FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'accountant', 'system'))
  WITH CHECK (app_scope_in('owner', 'accountant', 'system'));
--> statement-breakpoint
-- Partner commissions: owner and accountant.
ALTER TABLE partner_commissions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY partner_commissions_scope ON partner_commissions FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'accountant', 'system'))
  WITH CHECK (app_scope_in('owner', 'accountant', 'system'));
--> statement-breakpoint
-- Pay models: owner and accountant; an installer own (own payouts, PLANNER_DEV §4).
ALTER TABLE pay_models ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY pay_models_scope ON pay_models FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()))
  WITH CHECK (app_scope_in('owner', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()));
--> statement-breakpoint
-- Payouts: owner and accountant; an installer own.
ALTER TABLE payouts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payouts_scope ON payouts FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()))
  WITH CHECK (app_scope_in('owner', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()));
--> statement-breakpoint
-- Payout accruals: owner and accountant; an installer own.
ALTER TABLE payout_accruals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payout_accruals_scope ON payout_accruals FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()))
  WITH CHECK (app_scope_in('owner', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()));
--> statement-breakpoint
-- Complaints and warranty cases: staff only.
ALTER TABLE cases ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY cases_scope ON cases FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'accountant', 'system'));
--> statement-breakpoint
-- Reviews: staff only.
ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY reviews_scope ON reviews FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'accountant', 'system'));
--> statement-breakpoint
-- Follow-ups: owner and manager (client conversations; not the accountant, PLANNER_DEV §4).
ALTER TABLE follow_ups ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY follow_ups_scope ON follow_ups FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Messages to clients: owner and manager.
ALTER TABLE message_queue ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY message_queue_scope ON message_queue FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Review requests: owner and manager; an installer those of own orders («Pedir avaliação», B-26).
ALTER TABLE review_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY review_requests_scope ON review_requests FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM orders o WHERE o.id = review_requests.order_id)))
  WITH CHECK (app_scope_in('owner', 'manager', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM orders o WHERE o.id = review_requests.order_id)));
--> statement-breakpoint
-- Tasks: the owner every task; every other known role own tasks (docs/03_screens.md §8).
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tasks_scope ON tasks FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system')
    OR (app_scope_in('manager', 'accountant', 'installer', 'contractor') AND assignee_id = app_scope_user()))
  WITH CHECK (app_scope_in('owner', 'system')
    OR (app_scope_in('manager', 'accountant', 'installer', 'contractor') AND assignee_id = app_scope_user()));
--> statement-breakpoint
-- Tools held: staff; an installer own.
ALTER TABLE tool_assignments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tool_assignments_scope ON tool_assignments FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()))
  WITH CHECK (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()));
--> statement-breakpoint
-- Stock movements: staff; an installer own.
ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY stock_movements_scope ON stock_movements FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()))
  WITH CHECK (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()));
