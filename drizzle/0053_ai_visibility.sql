CREATE TYPE "public"."ai_engine" AS ENUM('chatgpt', 'gemini', 'perplexity', 'claude');--> statement-breakpoint
CREATE TYPE "public"."ai_prompt_lang" AS ENUM('pt', 'en');--> statement-breakpoint
CREATE TABLE "ai_visibility_prompts" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"text" text NOT NULL,
	"lang" "ai_prompt_lang" NOT NULL,
	"city_id" uuid,
	"service" text NOT NULL,
	"segment" "client_channel" NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_visibility_prompts_text" CHECK (char_length("ai_visibility_prompts"."text") between 5 and 200),
	CONSTRAINT "ai_visibility_prompts_service" CHECK (char_length("ai_visibility_prompts"."service") between 1 and 40)
);
--> statement-breakpoint
CREATE TABLE "ai_visibility_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"prompt_id" uuid NOT NULL,
	"question" text NOT NULL,
	"engine" "ai_engine" NOT NULL,
	"ran_at" timestamp with time zone NOT NULL,
	"mentioned" boolean NOT NULL,
	"position" smallint,
	"competitors" text[] DEFAULT '{}'::text[] NOT NULL,
	"excerpt" text,
	"checked_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_visibility_runs_position" CHECK ("ai_visibility_runs"."position" is null or ("ai_visibility_runs"."mentioned" and "ai_visibility_runs"."position" between 1 and 50)),
	CONSTRAINT "ai_visibility_runs_competitors" CHECK (cardinality("ai_visibility_runs"."competitors") <= 10),
	CONSTRAINT "ai_visibility_runs_excerpt" CHECK (char_length("ai_visibility_runs"."excerpt") <= 300)
);
--> statement-breakpoint
ALTER TABLE "ai_visibility_prompts" ADD CONSTRAINT "ai_visibility_prompts_city_id_cities_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."cities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_visibility_runs" ADD CONSTRAINT "ai_visibility_runs_prompt_id_ai_visibility_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."ai_visibility_prompts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_visibility_runs" ADD CONSTRAINT "ai_visibility_runs_checked_by_users_id_fk" FOREIGN KEY ("checked_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_visibility_runs_ran_idx" ON "ai_visibility_runs" USING btree ("ran_at");--> statement-breakpoint
CREATE INDEX "ai_visibility_runs_prompt_idx" ON "ai_visibility_runs" USING btree ("prompt_id");
--> statement-breakpoint
-- C-21: who sees and writes the AI visibility check (docs/adr/0011-row-level-security.md). Read by
-- the owner, a manager and the server, as Metrics. The questions are the owner's (Settings); an
-- answer is recorded by whoever may edit Marketing, the owner or a manager. An installer, a
-- contractor and the accountant see none. Grants to casaprumo_app come from the default privileges
-- of 0002, less what is taken away below.
ALTER TABLE ai_visibility_prompts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ai_visibility_prompts_read ON ai_visibility_prompts FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
CREATE POLICY ai_visibility_prompts_write ON ai_visibility_prompts FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'system'))
  WITH CHECK (app_scope_in('owner', 'system'));
--> statement-breakpoint
-- A question is switched off, never deleted: its answers name it.
REVOKE DELETE ON ai_visibility_prompts FROM casaprumo_app;
--> statement-breakpoint
ALTER TABLE ai_visibility_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ai_visibility_runs_read ON ai_visibility_runs FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
CREATE POLICY ai_visibility_runs_write ON ai_visibility_runs FOR ALL TO casaprumo_app
  USING (app_scope_in('owner', 'manager', 'system'))
  WITH CHECK (app_scope_in('owner', 'manager', 'system'));
--> statement-breakpoint
-- An answer is a record of what was seen: it is put away (deleted_at), never changed or removed.
REVOKE UPDATE, DELETE ON ai_visibility_runs FROM casaprumo_app;
--> statement-breakpoint
GRANT UPDATE (deleted_at) ON ai_visibility_runs TO casaprumo_app;
