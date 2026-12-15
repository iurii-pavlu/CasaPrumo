CREATE TABLE "telegram_bot" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"singleton" boolean DEFAULT true NOT NULL,
	"token_enc" text NOT NULL,
	"token_last4" text NOT NULL,
	"bot_username" text,
	"status" text DEFAULT 'not_tested' NOT NULL,
	"last_test_at" timestamp with time zone,
	"last_error_code" text,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telegram_bot_singleton_true" CHECK ("telegram_bot"."singleton"),
	CONSTRAINT "telegram_bot_status" CHECK ("telegram_bot"."status" in ('not_tested', 'ok', 'error')),
	CONSTRAINT "telegram_bot_token_last4" CHECK (char_length("telegram_bot"."token_last4") = 4),
	CONSTRAINT "telegram_bot_token_enc_format" CHECK ("telegram_bot"."token_enc" like 'v1:%')
);
--> statement-breakpoint
CREATE TABLE "telegram_links" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"kind" text NOT NULL,
	"user_id" uuid,
	"code_hash" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"recipient_id" uuid,
	CONSTRAINT "telegram_links_kind" CHECK ("telegram_links"."kind" in ('user', 'group')),
	CONSTRAINT "telegram_links_user_for_kind" CHECK (("telegram_links"."kind" = 'user') = ("telegram_links"."user_id" is not null)),
	CONSTRAINT "telegram_links_code_hash_format" CHECK ("telegram_links"."code_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "telegram_links_expiry" CHECK ("telegram_links"."expires_at" > "telegram_links"."created_at"),
	CONSTRAINT "telegram_links_used" CHECK (("telegram_links"."used_at" is null) = ("telegram_links"."recipient_id" is null))
);
--> statement-breakpoint
CREATE TABLE "telegram_recipients" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"kind" text NOT NULL,
	"user_id" uuid,
	"chat_id" bigint NOT NULL,
	"title" text,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"unlinked_at" timestamp with time zone,
	"unlinked_by" uuid,
	CONSTRAINT "telegram_recipients_kind" CHECK ("telegram_recipients"."kind" in ('user', 'group')),
	CONSTRAINT "telegram_recipients_user_for_kind" CHECK (("telegram_recipients"."kind" = 'user') = ("telegram_recipients"."user_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "telegram_bot" ADD CONSTRAINT "telegram_bot_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telegram_links" ADD CONSTRAINT "telegram_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telegram_links" ADD CONSTRAINT "telegram_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telegram_links" ADD CONSTRAINT "telegram_links_recipient_id_telegram_recipients_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."telegram_recipients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telegram_recipients" ADD CONSTRAINT "telegram_recipients_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telegram_recipients" ADD CONSTRAINT "telegram_recipients_unlinked_by_users_id_fk" FOREIGN KEY ("unlinked_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "telegram_bot_singleton_key" ON "telegram_bot" USING btree ("singleton");--> statement-breakpoint
CREATE UNIQUE INDEX "telegram_links_code_hash_key" ON "telegram_links" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "telegram_links_user_idx" ON "telegram_links" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "telegram_recipients_active_user_key" ON "telegram_recipients" USING btree ("user_id") WHERE "telegram_recipients"."unlinked_at" is null and "telegram_recipients"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "telegram_recipients_active_chat_key" ON "telegram_recipients" USING btree ("chat_id") WHERE "telegram_recipients"."unlinked_at" is null;