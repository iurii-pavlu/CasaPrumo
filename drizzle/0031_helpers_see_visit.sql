-- B1c (owner's decision of 22/12/2026): an installer who helps on an order sees its visit on the
-- phone, read-only: the day, the time and the address. Only the lead (the visit's own installer)
-- starts and finishes it and shows the Pix: the phone's steps are a server service that still
-- refuses anyone but the visit's installer (`lockOwnJob`, B-21a), and nothing here lets an
-- installer write a job. The helper's own row on `order_installers` is what the subquery reads
-- (its read policy shows an installer only their own rows), and orders and clients already show
-- an installer every order they are on (migration 0013).
DROP POLICY jobs_read ON jobs;
--> statement-breakpoint
CREATE POLICY jobs_read ON jobs FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'accountant', 'system')
    OR (app_scope_role() = 'installer' AND (
      installer_id = app_scope_user()
      OR EXISTS (SELECT 1 FROM order_installers oi WHERE oi.order_id = jobs.order_id AND oi.user_id = app_scope_user())
    )));
