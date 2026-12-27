-- C-27: erasing a client (LGPD) takes the words and the phone out of their prepared messages.
-- A `message_queue` row holds the text written to the client (with their name) and a wa.me link
-- with their full phone. When `clients.deleted_at` is set, whoever sets it (the panel, a job or the
-- owner's own SQL), every message of that client, of any kind and status, keeps only a dash and a
-- link without a number, in the same transaction. The row itself stays: what was sent and when is
-- counted by the mailing log and the reporting views, without the person.
--
-- SECURITY DEFINER (owner of the tables, fixed search_path): the messages must be found whatever
-- the row scope of the transaction that erases the client. Same values as ERASED_MESSAGE in
-- src/server/messaging/erased.ts.
CREATE OR REPLACE FUNCTION clients_erase_messages() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE message_queue
     SET rendered_text = '—', wa_link = 'https://wa.me/', updated_at = now()
   WHERE client_id = NEW.id;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER clients_erase_messages
  AFTER UPDATE OF deleted_at ON clients
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION clients_erase_messages();
