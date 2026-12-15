CREATE TYPE "public"."commission_status" AS ENUM('accrued', 'paid', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."ledger_category" AS ENUM('services', 'measurementVisit', 'ads', 'consumables', 'fuel', 'tools', 'software', 'protection', 'taxes', 'payouts', 'other');--> statement-breakpoint
CREATE TYPE "public"."ledger_type" AS ENUM('income', 'expense', 'investment');--> statement-breakpoint
CREATE TYPE "public"."pay_model_type" AS ENUM('fixed', 'fixed_plus_bonus', 'pct_of_job');--> statement-breakpoint
CREATE TYPE "public"."payment_status" AS ENUM('pending', 'confirmed', 'reversed');--> statement-breakpoint
CREATE TYPE "public"."payout_status" AS ENUM('due', 'paid');--> statement-breakpoint
CREATE TYPE "public"."pix_charge_status" AS ENUM('active', 'paid', 'expired', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."pix_provider" AS ENUM('inter', 'mock');--> statement-breakpoint
CREATE TYPE "public"."unmatched_reason" AS ENUM('no_txid', 'unknown_txid', 'charge_closed', 'other');--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"type" "ledger_type" NOT NULL,
	"category" "ledger_category" NOT NULL,
	"amount_cents" bigint NOT NULL,
	"date" date NOT NULL,
	"method" "payment_method",
	"description" text NOT NULL,
	"order_id" uuid,
	"payment_id" uuid,
	"payout_id" uuid,
	"attachment_id" uuid,
	"city_id" uuid,
	"person_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ledger_entries_amount_positive" CHECK ("ledger_entries"."amount_cents" > 0),
	CONSTRAINT "ledger_entries_category_type" CHECK (case "ledger_entries"."type"
        when 'income' then "ledger_entries"."category" in ('services', 'measurementVisit')
        when 'expense' then "ledger_entries"."category" in ('ads', 'consumables', 'fuel', 'tools', 'software', 'protection', 'taxes', 'payouts', 'other')
        else "ledger_entries"."category" in ('tools', 'other')
      end),
	CONSTRAINT "ledger_entries_payment_income" CHECK ("ledger_entries"."payment_id" is null or "ledger_entries"."type" = 'income'),
	CONSTRAINT "ledger_entries_payout_expense" CHECK ("ledger_entries"."payout_id" is null or ("ledger_entries"."type" = 'expense' and "ledger_entries"."category" = 'payouts'))
);
--> statement-breakpoint
CREATE TABLE "partner_commissions" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"partner_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"base_cents" bigint NOT NULL,
	"rate_bp" integer NOT NULL,
	"amount_cents" bigint NOT NULL,
	"status" "commission_status" DEFAULT 'accrued' NOT NULL,
	"paid_at" timestamp with time zone,
	"method" "payment_method",
	"proof_file_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "partner_commissions_base" CHECK ("partner_commissions"."base_cents" >= 0),
	CONSTRAINT "partner_commissions_rate" CHECK ("partner_commissions"."rate_bp" between 0 and 10000),
	CONSTRAINT "partner_commissions_amount" CHECK ("partner_commissions"."amount_cents" >= 0),
	CONSTRAINT "partner_commissions_paid" CHECK (("partner_commissions"."status" = 'paid') = ("partner_commissions"."paid_at" is not null) and ("partner_commissions"."status" <> 'paid' or "partner_commissions"."method" is not null))
);
--> statement-breakpoint
CREATE TABLE "pay_models" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"type" "pay_model_type" NOT NULL,
	"params" jsonb NOT NULL,
	"effective_from" date NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_models_params" CHECK (coalesce(case
        when jsonb_typeof("pay_models"."params") <> 'object' then false
        when "pay_models"."type" = 'pct_of_job' then
          jsonb_typeof("pay_models"."params" -> 'share_bp') = 'number'
          and ("pay_models"."params" ->> 'share_bp') ~ '^[0-9]+$'
          and ("pay_models"."params" ->> 'share_bp')::numeric between 1 and 10000
        when "pay_models"."type" = 'fixed' then
          jsonb_typeof("pay_models"."params" -> 'monthly_cents') = 'number'
          and ("pay_models"."params" ->> 'monthly_cents') ~ '^[0-9]+$'
        else
          jsonb_typeof("pay_models"."params" -> 'monthly_cents') = 'number'
          and ("pay_models"."params" ->> 'monthly_cents') ~ '^[0-9]+$'
          and jsonb_typeof("pay_models"."params" -> 'bonus_per_order_cents') = 'number'
          and ("pay_models"."params" ->> 'bonus_per_order_cents') ~ '^[0-9]+$'
          and jsonb_typeof("pay_models"."params" -> 'bonus_after_orders') = 'number'
          and ("pay_models"."params" ->> 'bonus_after_orders') ~ '^[0-9]+$'
      end, false))
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"order_id" uuid,
	"pix_charge_id" uuid,
	"method" "payment_method" NOT NULL,
	"amount_cents" bigint NOT NULL,
	"status" "payment_status" DEFAULT 'confirmed' NOT NULL,
	"txid" text,
	"e2e_id" text,
	"paid_at" timestamp with time zone NOT NULL,
	"payer_name_masked" text,
	"raw_ref" text,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_amount_positive" CHECK ("payments"."amount_cents" > 0),
	CONSTRAINT "payments_txid_format" CHECK ("payments"."txid" is null or "payments"."txid" ~ '^[a-zA-Z0-9]{26,35}$'),
	CONSTRAINT "payments_e2e_id_format" CHECK ("payments"."e2e_id" is null or "payments"."e2e_id" ~ '^E[0-9]{8}[0-9]{12}[a-zA-Z0-9]{11}$'),
	CONSTRAINT "payments_pix_ids" CHECK (("payments"."method" = 'pix') = ("payments"."e2e_id" is not null) and ("payments"."txid" is null or "payments"."method" = 'pix')),
	CONSTRAINT "payments_charge_complete" CHECK ("payments"."pix_charge_id" is null or ("payments"."order_id" is not null and "payments"."txid" is not null)),
	CONSTRAINT "payments_order_unless_pix" CHECK ("payments"."order_id" is not null or "payments"."method" = 'pix')
);
--> statement-breakpoint
CREATE TABLE "payout_accruals" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"payout_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"pay_model_id" uuid,
	"base_cents" bigint NOT NULL,
	"rate_bp" integer NOT NULL,
	"amount_cents" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payout_accruals_base" CHECK ("payout_accruals"."base_cents" >= 0),
	CONSTRAINT "payout_accruals_rate" CHECK ("payout_accruals"."rate_bp" between 0 and 10000),
	CONSTRAINT "payout_accruals_amount" CHECK ("payout_accruals"."amount_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payouts" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"due_on" date NOT NULL,
	"amount_cents" bigint DEFAULT 0 NOT NULL,
	"status" "payout_status" DEFAULT 'due' NOT NULL,
	"paid_at" timestamp with time zone,
	"method" "payment_method",
	"proof_file_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payouts_id_user_key" UNIQUE("id","user_id"),
	CONSTRAINT "payouts_amount" CHECK ("payouts"."amount_cents" >= 0),
	CONSTRAINT "payouts_period" CHECK ("payouts"."period_end" >= "payouts"."period_start"),
	CONSTRAINT "payouts_paid" CHECK (("payouts"."status" = 'paid') = ("payouts"."paid_at" is not null) and ("payouts"."status" <> 'paid' or "payouts"."method" is not null))
);
--> statement-breakpoint
CREATE TABLE "pix_charges" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"order_id" uuid NOT NULL,
	"txid" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"status" "pix_charge_status" DEFAULT 'active' NOT NULL,
	"qr_payload" text,
	"provider" "pix_provider" DEFAULT 'inter' NOT NULL,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pix_charges_id_order_txid_key" UNIQUE("id","order_id","txid"),
	CONSTRAINT "pix_charges_txid_format" CHECK ("pix_charges"."txid" ~ '^[a-zA-Z0-9]{26,35}$'),
	CONSTRAINT "pix_charges_amount_positive" CHECK ("pix_charges"."amount_cents" > 0),
	CONSTRAINT "pix_charges_expires_after_created" CHECK ("pix_charges"."expires_at" > "pix_charges"."created_at"),
	CONSTRAINT "pix_charges_paid_at" CHECK (("pix_charges"."status" = 'paid') = ("pix_charges"."paid_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "unmatched_payments" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"payment_id" uuid NOT NULL,
	"reason" "unmatched_reason" NOT NULL,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"resolution_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unmatched_payments_resolved" CHECK (("unmatched_payments"."resolved_by" is null) = ("unmatched_payments"."resolved_at" is null))
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "paid_override_by" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "paid_override_reason" text;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_payout_id_payouts_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payouts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_attachment_id_files_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."files"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_city_id_cities_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."cities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_person_id_users_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_commissions" ADD CONSTRAINT "partner_commissions_proof_file_id_files_id_fk" FOREIGN KEY ("proof_file_id") REFERENCES "public"."files"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_models" ADD CONSTRAINT "pay_models_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_models" ADD CONSTRAINT "pay_models_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_pix_charge_fk" FOREIGN KEY ("pix_charge_id","order_id","txid") REFERENCES "public"."pix_charges"("id","order_id","txid") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_accruals" ADD CONSTRAINT "payout_accruals_pay_model_id_pay_models_id_fk" FOREIGN KEY ("pay_model_id") REFERENCES "public"."pay_models"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_accruals" ADD CONSTRAINT "payout_accruals_payout_fk" FOREIGN KEY ("payout_id","user_id") REFERENCES "public"."payouts"("id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_accruals" ADD CONSTRAINT "payout_accruals_order_installer_fk" FOREIGN KEY ("order_id","user_id") REFERENCES "public"."order_installers"("order_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_proof_file_id_files_id_fk" FOREIGN KEY ("proof_file_id") REFERENCES "public"."files"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pix_charges" ADD CONSTRAINT "pix_charges_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unmatched_payments" ADD CONSTRAINT "unmatched_payments_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unmatched_payments" ADD CONSTRAINT "unmatched_payments_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ledger_entries_date_idx" ON "ledger_entries" USING btree ("date","type");--> statement-breakpoint
CREATE INDEX "ledger_entries_order_idx" ON "ledger_entries" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_entries_payment_key" ON "ledger_entries" USING btree ("payment_id") WHERE "ledger_entries"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_entries_payout_key" ON "ledger_entries" USING btree ("payout_id") WHERE "ledger_entries"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "partner_commissions_one_per_order" ON "partner_commissions" USING btree ("order_id") WHERE "partner_commissions"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "partner_commissions_partner_idx" ON "partner_commissions" USING btree ("partner_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "pay_models_user_effective_key" ON "pay_models" USING btree ("user_id","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_e2e_id_key" ON "payments" USING btree ("e2e_id");--> statement-breakpoint
CREATE INDEX "payments_order_idx" ON "payments" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "payments_paid_at_idx" ON "payments" USING btree ("paid_at");--> statement-breakpoint
CREATE INDEX "payments_txid_idx" ON "payments" USING btree ("txid");--> statement-breakpoint
CREATE UNIQUE INDEX "payout_accruals_order_user_key" ON "payout_accruals" USING btree ("order_id","user_id");--> statement-breakpoint
CREATE INDEX "payout_accruals_payout_idx" ON "payout_accruals" USING btree ("payout_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payouts_user_period_key" ON "payouts" USING btree ("user_id","period_start");--> statement-breakpoint
CREATE INDEX "payouts_status_due_idx" ON "payouts" USING btree ("status","due_on");--> statement-breakpoint
CREATE UNIQUE INDEX "pix_charges_txid_key" ON "pix_charges" USING btree ("txid");--> statement-breakpoint
CREATE UNIQUE INDEX "pix_charges_one_active_per_order" ON "pix_charges" USING btree ("order_id") WHERE "pix_charges"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "unmatched_payments_payment_key" ON "unmatched_payments" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "unmatched_payments_open_idx" ON "unmatched_payments" USING btree ("created_at") WHERE "unmatched_payments"."resolved_at" is null;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_paid_override_by_users_id_fk" FOREIGN KEY ("paid_override_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_paid_override" CHECK (("orders"."paid_override_by" is null) = ("orders"."paid_override_reason" is null)
        and ("orders"."paid_override_by" is null or "orders"."status" = 'paid')
        and ("orders"."paid_override_reason" is null or length(trim("orders"."paid_override_reason")) > 0));