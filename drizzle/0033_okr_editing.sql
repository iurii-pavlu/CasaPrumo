-- B-51b: the owner creates and edits sprints, objectives and key results in the panel.
-- `sprints.is_preparation`: the preparation before a sales sprint, never counted for the launch of
-- new cities. `key_results.is_later`: waits for a third party, outside every score until switched on.
ALTER TABLE "key_results" ADD COLUMN "is_later" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sprints" ADD COLUMN "is_preparation" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- The agents' OKR view says both, so a report never calls a «later» key result behind. CREATE OR
-- REPLACE keeps the owner (casaprumo_reporting) and the grants; the first columns are unchanged.
CREATE OR REPLACE VIEW reporting.v_okr_progress WITH (security_barrier = true) AS
SELECT
  kr.id AS kr_id,
  s.name AS sprint,
  s.starts_on,
  s.ends_on,
  ob.title_ru AS objective_ru,
  ob.title_pt AS objective_pt,
  kr.label_ru,
  kr.label_pt,
  kr.unit::text AS unit,
  kr.target_value,
  kr.current_value,
  kr.score_bp,
  kr.confidence,
  kr.metric_binding,
  c.last_checkin_at,
  s.is_preparation,
  kr.is_later
FROM key_results kr
JOIN objectives ob ON ob.id = kr.objective_id
JOIN sprints s ON s.id = ob.sprint_id
LEFT JOIN LATERAL (SELECT max(created_at) AS last_checkin_at FROM checkins WHERE kr_id = kr.id) c ON true
WHERE kr.deleted_at IS NULL AND ob.deleted_at IS NULL;
