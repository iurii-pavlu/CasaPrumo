ALTER TABLE "clients" ADD COLUMN "place_lat" double precision;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "place_lng" double precision;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_place_point" CHECK (("clients"."place_lat" is null) = ("clients"."place_lng" is null)
        and ("clients"."place_lat" is null or ("clients"."place_lat" between -90 and 90 and "clients"."place_lng" between -180 and 180)));--> statement-breakpoint
-- MAP-1: the point of a client's home on the map is personal data (LGPD). Erasing the client
-- (setting `clients.deleted_at`, whoever sets it, as in 0052) takes the point off the row in the
-- same statement, and an erased client never gets one again.
CREATE OR REPLACE FUNCTION clients_erase_point() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW.place_lat := NULL;
  NEW.place_lng := NULL;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER clients_erase_point
  BEFORE INSERT OR UPDATE ON clients
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION clients_erase_point();
