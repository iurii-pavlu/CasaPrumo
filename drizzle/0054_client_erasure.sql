CREATE TABLE "client_erasures" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"client_id" uuid NOT NULL,
	"erased_at" timestamp with time zone NOT NULL,
	"erased_by" uuid,
	"file_prefixes" text[] NOT NULL,
	"files_erased_at" timestamp with time zone,
	"files_erased" integer,
	CONSTRAINT "client_erasures_files" CHECK (("client_erasures"."files_erased_at" is null) = ("client_erasures"."files_erased" is null)
        and coalesce("client_erasures"."files_erased", 0) >= 0)
);
--> statement-breakpoint
ALTER TABLE "clients" ALTER COLUMN "phone_e164" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "client_erasures" ADD CONSTRAINT "client_erasures_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_erasures" ADD CONSTRAINT "client_erasures_erased_by_users_id_fk" FOREIGN KEY ("erased_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "client_erasures_client_key" ON "client_erasures" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "client_erasures_files_idx" ON "client_erasures" USING btree ("erased_at") WHERE "client_erasures"."files_erased_at" is null;--> statement-breakpoint
-- C-30: erasing a client's personal data at their request (LGPD art. 18; docs/LGPD.md lists every
-- place and why it is erased, replaced or kept; docs/adr/0016-client-erasure.md).
--
-- Setting `clients.deleted_at` IS the erasure, whoever sets it, as C-27 did for the messages: the
-- database empties the client's row and every row linked to it in the same transaction, so no way
-- of erasing a client can forget a place. Rows of orders and money stay (amounts, dates, order
-- numbers, Pix ids), without the person. There is no way back: the values are gone.
--
-- 1. Only the active owner erases. Until now row-level security let a manager set `deleted_at`, and
-- even delete a client without orders. The tables' owner (migrations, the console) is not checked, as
-- for every row-level rule here.
REVOKE DELETE, TRUNCATE ON clients FROM casaprumo_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION clients_erase_row() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  by_app boolean := current_user <> (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = TG_RELID);
BEGIN
  IF OLD.deleted_at IS NOT NULL THEN
    IF by_app THEN
      RAISE EXCEPTION 'an erased client is not changed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.deleted_at IS NULL THEN
    RETURN NEW;
  END IF;
  IF by_app AND NOT app_scope_is_owner() THEN
    RAISE EXCEPTION 'a client is erased by the owner only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.name := '—';
  NEW.phone_e164 := NULL;
  NEW.district := NULL;
  NEW.condo := NULL;
  NEW.address := NULL;
  NEW.access_status := NULL;
  NEW.birth_date := NULL;
  NEW.notes := NULL;
  NEW.tags := '{}';
  NEW.marketing_consent := false;
  NEW.consent_at := NULL;
  NEW.consent_source := NULL;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER clients_erase_row
  BEFORE UPDATE ON clients
  FOR EACH ROW EXECUTE FUNCTION clients_erase_row();
--> statement-breakpoint
-- 2. Texts that explain money (a refund's reason, an expense's description) are part of the books
-- and stay; the client's phone and the words of the name are taken out of them. A name written in
-- another form («Анны» for «Анна») is not recognised. `min_length` is the shortest text the
-- column's check allows.
CREATE OR REPLACE FUNCTION erase_person_from(t text, person text, phone text, min_length integer) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE
  word text;
  digits text := regexp_replace(coalesce(phone, ''), '\D', '', 'g');
BEGIN
  IF t IS NULL THEN
    RETURN NULL;
  END IF;
  IF length(digits) >= 8 THEN
    -- The number as it may be typed: with or without +55, the area code and the leading 9.
    t := regexp_replace(t,
      '(\+?\m55[ .-]?)?(\(?\m0?' || substr(digits, 3, 2) || '\)?[ .-]?)?(9[ .-]?)?'
        || left(right(digits, 8), 4) || '[ .-]?' || right(digits, 4), '—', 'g');
  END IF;
  -- Whole words of 3 letters or longer (not «de», «da»), whatever the case. Split at ASCII
  -- punctuation, so no word holds a character with a meaning in a regular expression.
  FOR word IN
    SELECT w FROM regexp_split_to_table(person, '[[:space:][:punct:]«»—]+') AS w
     WHERE length(w) >= 3 ORDER BY length(w) DESC
  LOOP
    t := regexp_replace(t, '(^|[[:space:][:punct:]«»—])' || word || '(?=$|[[:space:][:punct:]«»—])', '\1—', 'gi');
  END LOOP;
  RETURN CASE WHEN length(trim(t)) >= min_length THEN t ELSE 'Удалено (LGPD)' END;
END;
$$;
--> statement-breakpoint
-- 3. Everything linked to the client. SECURITY DEFINER (owner of the tables, fixed search_path): the
-- rows must be found whatever the row scope, and the app's login may not delete some of them.
-- Takes the place of `clients_erase_messages` (migration 0052), which emptied the messages only.
DROP TRIGGER clients_erase_messages ON clients;
--> statement-breakpoint
DROP FUNCTION clients_erase_messages();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION clients_erase_linked() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  client_orders uuid[] := ARRAY(SELECT id FROM orders WHERE client_id = NEW.id);
  client_leads uuid[] := ARRAY(SELECT id FROM leads WHERE client_id = NEW.id);
  client_jobs uuid[] := ARRAY(SELECT id FROM jobs WHERE order_id = ANY (client_orders));
  client_quotes uuid[] := ARRAY(SELECT id FROM quotes WHERE order_id = ANY (client_orders));
  -- Also a Pix on one of the client's QR codes that waits in «Pix без заказа» with no order yet.
  client_payments uuid[] := ARRAY(
    SELECT id FROM payments
     WHERE order_id = ANY (client_orders)
        OR txid IN (SELECT txid FROM pix_charges WHERE order_id = ANY (client_orders)));
  client_sets uuid[] := ARRAY(SELECT id FROM measurement_sets WHERE order_id = ANY (client_orders));
  client_photos uuid[] := ARRAY(
    SELECT f.id FROM files f JOIN measurements m
        ON f.id = m.photo_file_id OR (f.entity_type = 'measurement' AND f.entity_id = m.id)
     WHERE m.set_id = ANY (client_sets));
BEGIN
  -- Messages to the client (C-27). Same values as ERASED_MESSAGE in src/server/messaging/erased.ts.
  UPDATE message_queue
     SET rendered_text = '—', wa_link = 'https://wa.me/', updated_at = now()
   WHERE client_id = NEW.id;

  -- The words of the lead, the order, its quotes, its cases.
  UPDATE leads SET utm = '{}' WHERE id = ANY (client_leads);
  UPDATE orders
     SET title = '—', paid_override_reason = erase_person_from(paid_override_reason, OLD.name, OLD.phone_e164, 1)
   WHERE id = ANY (client_orders);
  UPDATE quotes SET client_message = NULL, pdf_file_id = NULL WHERE id = ANY (client_quotes);
  UPDATE quote_items SET note = NULL, pt_phrase = NULL WHERE quote_id = ANY (client_quotes);
  UPDATE cases SET description = '—', resolution = CASE WHEN resolution IS NULL THEN NULL ELSE '—' END
   WHERE order_id = ANY (client_orders);
  -- A review on Google stays public there; here only its stars stay with the order.
  UPDATE reviews SET author_masked = NULL, external_id = NULL
   WHERE client_id = NEW.id OR order_id = ANY (client_orders);

  -- What was seen at the client's home: the position at Start, notes, measurements, photos.
  UPDATE jobs SET start_geo = NULL WHERE id = ANY (client_jobs);
  UPDATE stock_movements SET note = NULL WHERE job_id = ANY (client_jobs) AND note IS NOT NULL;
  DELETE FROM measurements WHERE set_id = ANY (client_sets);
  DELETE FROM measurement_sets WHERE id = ANY (client_sets);
  DELETE FROM order_photo_consents WHERE order_id = ANY (client_orders);
  UPDATE files SET deleted_at = coalesce(deleted_at, now())
   WHERE id = ANY (client_photos)
      OR (entity_type = 'job' AND entity_id = ANY (client_jobs))
      OR (entity_type = 'quote' AND entity_id = ANY (client_quotes));

  -- The Instagram bot's conversation, once a lead of this client points to it (C-14 links them).
  UPDATE bot_conversations
     SET manychat_contact_id = 'erased-' || id, ig_username = NULL, first_name = NULL, city = NULL,
         district = NULL, photo_url = NULL
   WHERE lead_id = ANY (client_leads);

  -- Money: the amounts, dates and Pix ids stay; the payer's name and the client's name in the texts go.
  UPDATE payments
     SET payer_name_masked = NULL,
         reversal_reason = erase_person_from(reversal_reason, OLD.name, OLD.phone_e164, 5)
   WHERE id = ANY (client_payments);
  UPDATE payment_refunds
     SET reason = erase_person_from(reason, OLD.name, OLD.phone_e164, 5),
         reversal_reason = erase_person_from(reversal_reason, OLD.name, OLD.phone_e164, 5)
   WHERE order_id = ANY (client_orders)
      OR payment_id = ANY (client_payments);
  UPDATE unmatched_payments SET resolution_note = erase_person_from(resolution_note, OLD.name, OLD.phone_e164, 1)
   WHERE payment_id = ANY (client_payments);
  -- «Pix без заказа · Joana S.» names the payer as the bank does: cut at the name.
  UPDATE ledger_entries
     SET description = CASE
           WHEN payment_id = ANY (client_payments) AND description LIKE 'Pix без заказа · %' THEN 'Pix без заказа'
           ELSE erase_person_from(description, OLD.name, OLD.phone_e164, 1) END
   WHERE order_id = ANY (client_orders) OR payment_id = ANY (client_payments);
  UPDATE partner_commissions SET reason = erase_person_from(reason, OLD.name, OLD.phone_e164, 5)
   WHERE order_id = ANY (client_orders);
  UPDATE overpayments SET reason = erase_person_from(reason, OLD.name, OLD.phone_e164, 5)
   WHERE order_id = ANY (client_orders);
  UPDATE payout_adjustments SET reason = erase_person_from(reason, OLD.name, OLD.phone_e164, 5)
   WHERE overpayment_id IN (SELECT id FROM overpayments WHERE order_id = ANY (client_orders));

  -- The files themselves are in the storage, out of this transaction: every folder of the client's
  -- visits and quotes is written down here and emptied after the commit (`eraseClientFiles`).
  INSERT INTO client_erasures (client_id, erased_at, erased_by, file_prefixes)
  VALUES (NEW.id, NEW.deleted_at, app_scope_user(),
    ARRAY(SELECT 'jobs/' || j || '/' FROM unnest(client_jobs) AS j)
    || ARRAY(SELECT 'quotes/' || q || '/' FROM unnest(client_quotes) AS q))
  ON CONFLICT (client_id) DO NOTHING;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER clients_erase_linked
  AFTER UPDATE OF deleted_at ON clients
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION clients_erase_linked();
--> statement-breakpoint
-- Nothing new is written for an erased client either: a message prepared at the same moment waited
-- for the erasure with the name and the phone already read. Fails that write; nothing is kept.
CREATE OR REPLACE FUNCTION refuse_erased_client() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  erased_at timestamptz;
BEGIN
  -- The lock waits for an erasure under way and then reads its result.
  SELECT deleted_at INTO erased_at FROM clients WHERE id = NEW.client_id FOR KEY SHARE;
  IF erased_at IS NOT NULL THEN
    RAISE EXCEPTION 'nothing is added for an erased client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER message_queue_live_client
  BEFORE INSERT ON message_queue FOR EACH ROW EXECUTE FUNCTION refuse_erased_client();
--> statement-breakpoint
CREATE TRIGGER leads_live_client
  BEFORE INSERT ON leads FOR EACH ROW EXECUTE FUNCTION refuse_erased_client();
--> statement-breakpoint
CREATE TRIGGER orders_live_client
  BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION refuse_erased_client();
--> statement-breakpoint
-- Clients marked deleted before this migration are erased now, by the same path.
DO $$
DECLARE
  old_client record;
BEGIN
  FOR old_client IN SELECT id, deleted_at FROM clients WHERE deleted_at IS NOT NULL LOOP
    UPDATE clients SET deleted_at = NULL WHERE id = old_client.id;
    UPDATE clients SET deleted_at = old_client.deleted_at WHERE id = old_client.id;
  END LOOP;
END $$;
--> statement-breakpoint
-- Checked only now, when every deleted client is empty: a client has a phone until erased, and an
-- erased one holds nothing about the person, so a deletion cannot be taken back either.
ALTER TABLE "clients" ADD CONSTRAINT "clients_erased_empty" CHECK (case when "clients"."deleted_at" is null then "clients"."phone_e164" is not null
        else "clients"."name" = '—' and "clients"."phone_e164" is null and "clients"."district" is null and "clients"."condo" is null
          and "clients"."address" is null and "clients"."access_status" is null and "clients"."birth_date" is null
          and "clients"."notes" is null and "clients"."tags" = '{}'::text[] and not "clients"."marketing_consent" end);
--> statement-breakpoint
-- 4. The list of erasures: which client, when, by whom, and whether the files are gone. The trigger
-- adds the rows; the app only marks the files done; nobody deletes one.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON client_erasures FROM casaprumo_app;
--> statement-breakpoint
GRANT UPDATE (files_erased_at, files_erased) ON client_erasures TO casaprumo_app;
--> statement-breakpoint
ALTER TABLE client_erasures ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY client_erasures_read ON client_erasures FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'system'));
--> statement-breakpoint
CREATE POLICY client_erasures_write ON client_erasures FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
