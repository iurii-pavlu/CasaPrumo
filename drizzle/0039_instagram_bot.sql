-- C-09: the Instagram Direct bot (docs/BACKEND.md §21). ManyChat reports each step to
-- POST /api/webhooks/manychat; the server writes one conversation per contact and each step once.
CREATE TYPE "public"."bot_conversation_status" AS ENUM('active', 'wa_clicked', 'human_requested', 'out_of_area');--> statement-breakpoint
CREATE TYPE "public"."bot_event" AS ENUM('started', 'step', 'wa_clicked', 'human_requested', 'out_of_area');--> statement-breakpoint
CREATE TABLE "bot_conversations" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"manychat_contact_id" text NOT NULL,
	"ig_username" text,
	"first_name" text,
	"city" text,
	"city_id" uuid,
	"district" text,
	"service" text,
	"photo_url" text,
	"status" "bot_conversation_status" DEFAULT 'active' NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"last_event_at" timestamp with time zone NOT NULL,
	"last_step" text NOT NULL,
	"qualified_at" timestamp with time zone,
	"wa_clicked_at" timestamp with time zone,
	"human_requested_at" timestamp with time zone,
	"lead_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_conversations_contact_format" CHECK ("bot_conversations"."manychat_contact_id" ~ '^[A-Za-z0-9_-]{1,64}$'),
	CONSTRAINT "bot_conversations_photo_https" CHECK ("bot_conversations"."photo_url" is null or "bot_conversations"."photo_url" like 'https://%'),
	CONSTRAINT "bot_conversations_order" CHECK ("bot_conversations"."last_event_at" >= "bot_conversations"."started_at"),
	CONSTRAINT "bot_conversations_lead_made" CHECK (("bot_conversations"."wa_clicked_at" is null and "bot_conversations"."human_requested_at" is null) or "bot_conversations"."lead_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "bot_step_events" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"event" "bot_event" NOT NULL,
	"step" text NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_step_events_step_format" CHECK ("bot_step_events"."step" ~ '^[a-z0-9_]{1,40}$')
);
--> statement-breakpoint
ALTER TABLE "leads" ALTER COLUMN "client_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_conversations" ADD CONSTRAINT "bot_conversations_city_id_cities_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."cities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_conversations" ADD CONSTRAINT "bot_conversations_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_step_events" ADD CONSTRAINT "bot_step_events_conversation_id_bot_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."bot_conversations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bot_conversations_contact_key" ON "bot_conversations" USING btree ("manychat_contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bot_conversations_lead_key" ON "bot_conversations" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "bot_conversations_started_idx" ON "bot_conversations" USING btree ("started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "bot_step_events_once_key" ON "bot_step_events" USING btree ("conversation_id","event","step");--> statement-breakpoint
CREATE INDEX "bot_step_events_ts_idx" ON "bot_step_events" USING btree ("ts");--> statement-breakpoint
-- The bot knows no phone, so its lead has no client yet; every other lead still needs one.
ALTER TABLE "leads" ADD CONSTRAINT "leads_client_known" CHECK ("leads"."client_id" is not null or "leads"."source" = 'instagram_dm');
--> statement-breakpoint
-- A conversation holds personal data: the owner, a manager and the server read it, only the server
-- writes it. Steps are facts, added and never changed. Erasure under LGPD runs as the tables' owner.
REVOKE DELETE ON bot_conversations FROM casaprumo_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE ON bot_step_events FROM casaprumo_app;
--> statement-breakpoint
ALTER TABLE bot_conversations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_conversations_read ON bot_conversations FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
CREATE POLICY bot_conversations_write ON bot_conversations FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (app_scope_in('system'));
--> statement-breakpoint
ALTER TABLE bot_step_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY bot_step_events_read ON bot_step_events FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
CREATE POLICY bot_step_events_write ON bot_step_events FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (app_scope_in('system'));
--> statement-breakpoint
-- The agents' lead view also shows a bot lead, which has no client yet: its city is the bot's, its
-- channel is empty. Same columns; CREATE OR REPLACE keeps the view's owner and grants.
CREATE OR REPLACE VIEW reporting.v_leads WITH (security_barrier = true) AS
SELECT
  l.id AS lead_id,
  l.first_message_at,
  (l.first_message_at AT TIME ZONE 'America/Sao_Paulo')::date AS day,
  l.source::text AS source,
  c.channel::text AS channel,
  l.campaign_code,
  ci.slug AS city,
  l.status::text AS status,
  o.number AS order_number,
  q.first_sent_at AS first_quote_sent_at,
  (extract(epoch FROM q.first_sent_at - l.first_message_at) / 60)::integer AS minutes_to_first_quote
FROM leads l
LEFT JOIN clients c ON c.id = l.client_id
LEFT JOIN bot_conversations b ON b.lead_id = l.id
LEFT JOIN LATERAL (
  SELECT id, number, city_id FROM orders WHERE lead_id = l.id AND deleted_at IS NULL ORDER BY created_at LIMIT 1
) o ON true
LEFT JOIN cities ci ON ci.id = coalesce(o.city_id, c.city_id, b.city_id)
LEFT JOIN LATERAL (
  SELECT min(sent_at) AS first_sent_at FROM quotes WHERE order_id = o.id AND deleted_at IS NULL
) q ON true
WHERE l.deleted_at IS NULL;
