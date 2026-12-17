-- B-19b: the margin snapshot of a paid order (docs/BACKEND.md §4.5). Its own table because the
-- manager reads `orders` (B-11): only the owner and the server ("system": order close, the nightly
-- margin_recalc job) read or write it. Grants to casaprumo_app come from the default privileges
-- of migration 0002. `orders.margin_snapshot` stays unused (dropping it needs the owner's yes).
CREATE TABLE "order_margins" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"revenue_cents" bigint NOT NULL,
	"margin_cents" bigint NOT NULL,
	"margin_bp" integer NOT NULL,
	"revenue_source" text NOT NULL,
	"breakdown" jsonb NOT NULL,
	"reason" text NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"computed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_margins_revenue" CHECK ("order_margins"."revenue_cents" >= 0),
	CONSTRAINT "order_margins_revenue_source" CHECK ("order_margins"."revenue_source" in ('final_amount', 'quote')),
	CONSTRAINT "order_margins_reason" CHECK ("order_margins"."reason" in ('close', 'nightly')),
	CONSTRAINT "order_margins_breakdown_object" CHECK (jsonb_typeof("order_margins"."breakdown") = 'object')
);
--> statement-breakpoint
ALTER TABLE "order_margins" ADD CONSTRAINT "order_margins_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_margins_paid_idx" ON "order_margins" USING btree ("paid_at");--> statement-breakpoint
ALTER TABLE order_margins ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY order_margins_read ON order_margins FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'system'));
--> statement-breakpoint
CREATE POLICY order_margins_write ON order_margins FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
