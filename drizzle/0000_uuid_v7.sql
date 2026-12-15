-- B-02: UUIDv7 ids (docs/BACKEND.md §1). PostgreSQL 17 has no built-in uuidv7();
-- this follows RFC 9562: 48-bit Unix time in milliseconds, version 7, then random bits.
-- When the server moves to PostgreSQL 18, a later migration may point it at the built-in uuidv7().
CREATE OR REPLACE FUNCTION uuid_generate_v7() RETURNS uuid
LANGUAGE sql VOLATILE PARALLEL SAFE AS $$
  SELECT encode(
    set_bit(
      set_bit(
        overlay(
          uuid_send(gen_random_uuid())
          PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
          FROM 1 FOR 6
        ),
        52, 1
      ),
      53, 1
    ),
    'hex'
  )::uuid
$$;
