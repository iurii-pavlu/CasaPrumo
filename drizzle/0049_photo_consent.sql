-- C-03: the client's answer about the photos of an order in marketing (docs/BACKEND.md §10). No
-- row means nobody asked, which counts as «no». The owner and a manager record an answer in the
-- panel; an installer's answer from the phone goes through the server service, which writes as
-- "system" (ADR 0011), so an installer only reads the answers of the orders they are on (the
-- subquery sees only their own `order_installers` rows). A withdrawn answer is an update to 'no':
-- the app never deletes a row. Grants to casaprumo_app come from the default privileges of 0002.
CREATE TYPE "public"."photo_consent_answer" AS ENUM('no', 'anonymous');--> statement-breakpoint
CREATE TYPE "public"."photo_consent_via" AS ENUM('on_site', 'whatsapp', 'phone', 'in_person');--> statement-breakpoint
CREATE TABLE "order_photo_consents" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"answer" "photo_consent_answer" NOT NULL,
	"via" "photo_consent_via" NOT NULL,
	"answered_at" timestamp with time zone NOT NULL,
	"recorded_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "order_photo_consents" ADD CONSTRAINT "order_photo_consents_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_photo_consents" ADD CONSTRAINT "order_photo_consents_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON order_photo_consents FROM casaprumo_app;
--> statement-breakpoint
ALTER TABLE order_photo_consents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY order_photo_consents_read ON order_photo_consents FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system')
    OR (app_scope_role() = 'installer' AND EXISTS (
      SELECT 1 FROM order_installers oi
      WHERE oi.order_id = order_photo_consents.order_id AND oi.user_id = app_scope_user()
    )));
--> statement-breakpoint
-- The owner and a manager write only in their own name.
CREATE POLICY order_photo_consents_write ON order_photo_consents FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_role() = 'system'
    OR (app_scope_in('owner', 'manager') AND recorded_by = app_scope_user()));
