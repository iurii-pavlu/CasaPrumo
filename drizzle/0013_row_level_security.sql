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
-- Each table has a read policy (FOR SELECT) and a write policy (FOR ALL) whose roles are a subset
-- of the readers, so writing never widens what a role sees. Staff (owner, manager, accountant,
-- system) read whole tables; which modules each opens is the role matrix (B-10). The accountant
-- only reads. Sales and order tables are written by the owner and the manager, money books and
-- payroll by the owner and the server ("system": webhooks, the worker's services). An installer
-- reads own jobs and the orders, clients, charges and payouts behind them and writes nothing
-- directly (the phone's actions are server services). A contractor reads own tasks and the manager
-- and contractor change own tasks; own campaign figures are not rows
-- of these tables (Phase C1 and B-41a give them as aggregates keyed by the campaign's contractor).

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
    RAISE EXCEPTION 'installer shares of order % add up to more than 10000 bp', NEW.order_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- Clients: staff read; owner and manager write; an installer reads the clients of own orders (name and address for the visit).
ALTER TABLE clients ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY clients_read ON clients FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM orders o WHERE o.client_id = clients.id)));
--> statement-breakpoint
CREATE POLICY clients_write ON clients FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Leads: staff read; owner and manager write.
ALTER TABLE leads ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY leads_read ON leads FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system'));
--> statement-breakpoint
CREATE POLICY leads_write ON leads FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Partners: staff read; owner and manager write (terms are the owner's, B-42).
ALTER TABLE partners ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY partners_read ON partners FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system'));
--> statement-breakpoint
CREATE POLICY partners_write ON partners FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Orders: staff read; owner and manager write; an installer reads the orders they are on.
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY orders_read ON orders FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM order_installers oi WHERE oi.order_id = orders.id AND oi.user_id = app_scope_user())));
--> statement-breakpoint
CREATE POLICY orders_write ON orders FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Installers of an order: staff read; owner and manager write; an installer reads own rows only
-- (never adds themselves to an order).
ALTER TABLE order_installers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY order_installers_read ON order_installers FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()));
--> statement-breakpoint
CREATE POLICY order_installers_write ON order_installers FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Jobs: staff read; owner and manager write; an installer reads own jobs only (BACKEND §13: cannot see
-- another installer's job). Start, Finish and the checklist from the phone (B-21a) go through a server
-- service that sets the times itself and writes as system, so an installer cannot backdate a start.
ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY jobs_read ON jobs FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND installer_id = app_scope_user()));
--> statement-breakpoint
CREATE POLICY jobs_write ON jobs FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Quotes: staff read; owner and manager write.
ALTER TABLE quotes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY quotes_read ON quotes FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system'));
--> statement-breakpoint
CREATE POLICY quotes_write ON quotes FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Quote lines: staff read; owner and manager write.
ALTER TABLE quote_items ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY quote_items_read ON quote_items FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system'));
--> statement-breakpoint
CREATE POLICY quote_items_write ON quote_items FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Pix charges: staff read; owner, manager and the server write; an installer reads those of own orders
-- (the QR on the phone; B-23 creates them through the server).
ALTER TABLE pix_charges ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY pix_charges_read ON pix_charges FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM orders o WHERE o.id = pix_charges.order_id)));
--> statement-breakpoint
CREATE POLICY pix_charges_write ON pix_charges FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Payments: staff read; the owner and the server (webhook) write; an installer reads those of own orders.
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payments_read ON payments FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM orders o WHERE o.id = payments.order_id)));
--> statement-breakpoint
CREATE POLICY payments_write ON payments FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
-- Unmatched Pix: owner and accountant read; the owner and the server write.
ALTER TABLE unmatched_payments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY unmatched_payments_read ON unmatched_payments FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'accountant', 'system'));
--> statement-breakpoint
CREATE POLICY unmatched_payments_write ON unmatched_payments FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
-- Ledger: owner and accountant read (the manager sees no P&L, PLANNER_DEV §4); the owner and the server write.
ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ledger_entries_read ON ledger_entries FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'accountant', 'system'));
--> statement-breakpoint
CREATE POLICY ledger_entries_write ON ledger_entries FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
-- Partner commissions: owner and accountant read; the owner and the server write.
ALTER TABLE partner_commissions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY partner_commissions_read ON partner_commissions FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'accountant', 'system'));
--> statement-breakpoint
CREATE POLICY partner_commissions_write ON partner_commissions FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
-- Pay models: owner and accountant read, an installer own; the owner and the server write.
ALTER TABLE pay_models ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY pay_models_read ON pay_models FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()));
--> statement-breakpoint
CREATE POLICY pay_models_write ON pay_models FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
-- Payouts: owner and accountant read, an installer own (read-only, PLANNER_DEV §4); the owner and the server write.
ALTER TABLE payouts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payouts_read ON payouts FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()));
--> statement-breakpoint
CREATE POLICY payouts_write ON payouts FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
-- Payout accruals: owner and accountant read, an installer own; the owner and the server write.
ALTER TABLE payout_accruals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payout_accruals_read ON payout_accruals FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()));
--> statement-breakpoint
CREATE POLICY payout_accruals_write ON payout_accruals FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
-- Complaints and warranty cases: staff read; owner and manager write.
ALTER TABLE cases ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY cases_read ON cases FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system'));
--> statement-breakpoint
CREATE POLICY cases_write ON cases FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Reviews: staff read; owner and manager write.
ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY reviews_read ON reviews FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system'));
--> statement-breakpoint
CREATE POLICY reviews_write ON reviews FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Follow-ups: owner and manager (client conversations; not the accountant, PLANNER_DEV §4).
ALTER TABLE follow_ups ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY follow_ups_read ON follow_ups FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
CREATE POLICY follow_ups_write ON follow_ups FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Messages to clients: owner and manager.
ALTER TABLE message_queue ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY message_queue_read ON message_queue FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
CREATE POLICY message_queue_write ON message_queue FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Review requests: owner and manager; an installer reads those of own orders («Pedir avaliação»,
-- B-26 writes through the server).
ALTER TABLE review_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY review_requests_read ON review_requests FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (SELECT 1 FROM orders o WHERE o.id = review_requests.order_id)));
--> statement-breakpoint
CREATE POLICY review_requests_write ON review_requests FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- Tools held: staff read, an installer own; the owner and the server write.
ALTER TABLE tool_assignments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tool_assignments_read ON tool_assignments FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()));
--> statement-breakpoint
CREATE POLICY tool_assignments_write ON tool_assignments FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
-- Stock movements: staff read, an installer own; the owner and the server write.
ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY stock_movements_read ON stock_movements FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND user_id = app_scope_user()));
--> statement-breakpoint
CREATE POLICY stock_movements_write ON stock_movements FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
-- Tasks: the owner every task; every other known role reads own tasks only (docs/03_screens.md §8);
-- the manager and a contractor tick off and add own tasks; the accountant and an installer only read.
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tasks_read ON tasks FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'system')
    OR (app_scope_in('manager', 'accountant', 'installer', 'contractor') AND assignee_id = app_scope_user()));
--> statement-breakpoint
CREATE POLICY tasks_write ON tasks FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system')
    OR (app_scope_in('manager', 'contractor') AND assignee_id = app_scope_user()))
  WITH CHECK (app_scope_in('owner', 'system')
    OR (app_scope_in('manager', 'contractor') AND assignee_id = app_scope_user()));
--> statement-breakpoint
-- The money check of migration 0006 (order_payment_state_check) reads every payment of an order
-- and locks the order: only its triggers may call it, never the app directly. The triggers run
-- as the owner of the tables, like the check itself.
ALTER FUNCTION orders_payment_state_trigger() SECURITY DEFINER SET search_path = public, pg_temp;
--> statement-breakpoint
ALTER FUNCTION order_money_rows_trigger() SECURITY DEFINER SET search_path = public, pg_temp;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION order_payment_state_check(uuid) FROM PUBLIC;
