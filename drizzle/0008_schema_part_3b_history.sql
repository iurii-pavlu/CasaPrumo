-- B-05b: history tables of core schema part 3b. The app role adds rows but does not change or
-- delete them (docs/BACKEND.md §20.1 one event stream; stock on hand = sum of movements; KR
-- check-ins are the progress history). A correction is a new row: an `adjustment` movement, a new
-- check-in. Erasure of a client's data under LGPD runs as the owner of the tables (BACKEND §1).
REVOKE UPDATE, DELETE ON metric_events, stock_movements, checkins FROM casaprumo_app;
