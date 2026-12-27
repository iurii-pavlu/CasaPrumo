-- C-11: the metric registry (docs/BACKEND.md §20.1–§20.2). One row per metric: its name, the view or
-- table it is counted from, which way is good, its norm and the cases below which it is grey. The
-- rows are those of src/features/metrics/definitions.ts (a test compares them); the figures are
-- counted in the code, so a definition changes only with it, in a migration.
CREATE TYPE "public"."metric_direction" AS ENUM('up', 'down');--> statement-breakpoint
CREATE TYPE "public"."metric_stage" AS ENUM('acquisition', 'activation', 'conversion', 'revenue', 'retention', 'referral', 'unit_economics', 'operations');--> statement-breakpoint
CREATE TYPE "public"."metric_unit" AS ENUM('count', 'cents', 'percent', 'ratio', 'minutes');--> statement-breakpoint
CREATE TABLE "metric_definitions" (
	"key" text PRIMARY KEY NOT NULL,
	"name_ru" text NOT NULL,
	"name_pt" text NOT NULL,
	"formula_view" text,
	"unit" "metric_unit" NOT NULL,
	"good_direction" "metric_direction",
	"aarrr_stage" "metric_stage" NOT NULL,
	"leading" boolean DEFAULT false NOT NULL,
	"target" numeric(14, 2),
	"min_n" integer,
	"owner_only" boolean DEFAULT false NOT NULL,
	CONSTRAINT "metric_definitions_key" CHECK ("metric_definitions"."key" ~ '^[a-z][a-z0-9_]{1,39}$'),
	CONSTRAINT "metric_definitions_min_n" CHECK ("metric_definitions"."min_n" > 0)
);
--> statement-breakpoint
INSERT INTO metric_definitions
  (key, name_ru, name_pt, formula_view, unit, good_direction, aarrr_stage, "leading", target, min_n, owner_only)
VALUES
  ('dialogs_started', 'Диалоги начаты', 'Conversas iniciadas', 'metric_events', 'count', 'up', 'acquisition', false, NULL, NULL, false),
  ('leads', 'Заявки', 'Pedidos de orçamento', 'v_leads', 'count', 'up', 'acquisition', false, NULL, NULL, false),
  ('ad_spend', 'Расход на рекламу', 'Gasto com anúncios', 'v_channel_performance', 'cents', NULL, 'acquisition', false, NULL, NULL, false),
  ('cost_per_dialog', 'Цена диалога', 'Custo por conversa', NULL, 'cents', 'down', 'acquisition', false, NULL, 10, false),
  ('web_sessions', 'Визиты на сайт', 'Visitas ao site', NULL, 'count', 'up', 'acquisition', false, NULL, NULL, false),
  ('web_conversions', 'Переходы с сайта в WhatsApp', 'Cliques do site para o WhatsApp', NULL, 'count', 'up', 'acquisition', false, NULL, NULL, false),
  ('ai_mention_rate', 'Ответы ИИ, где называют Casa Prumo', 'Respostas de IA que citam a Casa Prumo', NULL, 'percent', 'up', 'acquisition', false, NULL, 10, false),
  ('dialog_to_lead_rate', 'Диалог → заявка', 'Conversa → pedido', 'metric_events', 'percent', 'up', 'activation', false, NULL, 10, false),
  ('bot_completion_rate', 'Бот довёл до WhatsApp', 'Bot levou ao WhatsApp', NULL, 'percent', 'up', 'activation', true, NULL, 10, false),
  ('bot_step_drop_rate', 'Потери на шаге бота', 'Perda por etapa do bot', NULL, 'percent', 'down', 'activation', false, NULL, 10, false),
  ('quotes_sent', 'Сметы отправлены', 'Orçamentos enviados', 'v_quotes', 'count', 'up', 'conversion', false, NULL, NULL, false),
  ('lead_to_quote_rate', 'Заявка → смета отправлена', 'Pedido → orçamento enviado', 'v_leads', 'percent', 'up', 'conversion', false, NULL, 10, false),
  ('quote_within_hour_rate', 'Смета отправлена за 1 час', 'Orçamento enviado em até 1 hora', NULL, 'percent', 'up', 'conversion', true, NULL, 10, false),
  ('quotes_agreed', 'Сметы согласованы', 'Orçamentos aprovados', 'metric_events', 'count', 'up', 'conversion', false, NULL, NULL, false),
  ('lead_to_agreed_quote', 'Заявка → согласованная смета', 'Pedido → orçamento aprovado', 'metric_events', 'percent', 'up', 'conversion', false, 25, 10, false),
  ('agreed_to_paid_rate', 'Согласовано → оплачено', 'Aprovado → pago', 'metric_events', 'percent', 'up', 'conversion', false, NULL, 10, false),
  ('quotes_refused', 'Отказы от сметы по причинам', 'Orçamentos recusados por motivo', NULL, 'count', 'down', 'conversion', false, NULL, NULL, false),
  ('orders_paid', 'Оплаченные заказы', 'Pedidos pagos', 'v_orders', 'count', 'up', 'revenue', false, NULL, NULL, false),
  ('revenue', 'Выручка', 'Faturamento', 'v_orders', 'cents', 'up', 'revenue', false, NULL, NULL, false),
  ('avg_ticket', 'Средний чек', 'Ticket médio', 'v_orders', 'cents', 'up', 'revenue', false, 75000, 10, false),
  ('order_margin', 'Маржа заказа', 'Margem do pedido', 'order_margins', 'cents', 'up', 'revenue', false, NULL, 10, true),
  ('order_margin_rate', 'Маржа заказа, %', 'Margem do pedido, %', 'order_margins', 'percent', 'up', 'revenue', false, NULL, 10, true),
  ('gross_margin', 'Валовая маржа за месяц', 'Margem bruta do mês', 'v_pnl', 'cents', 'up', 'revenue', false, NULL, NULL, true),
  ('net_profit', 'Прибыль за месяц', 'Lucro do mês', 'v_pnl', 'cents', 'up', 'revenue', false, NULL, NULL, true),
  ('repeat_client_rate', 'Повторные клиенты', 'Clientes recorrentes', NULL, 'percent', 'up', 'retention', false, NULL, 10, false),
  ('referral_leads', 'Заявки по рекомендации', 'Pedidos por indicação', NULL, 'count', 'up', 'referral', false, NULL, NULL, false),
  ('reviews_5star', 'Отзывы 5★', 'Avaliações 5★', 'v_reviews', 'count', 'up', 'referral', false, NULL, NULL, false),
  ('review_rate', 'Оплачено → отзыв 5★', 'Pago → avaliação 5★', 'metric_events', 'percent', 'up', 'referral', false, NULL, 10, false),
  ('partner_orders', 'Заказы от партнёров (B2B)', 'Pedidos de parceiros (B2B)', NULL, 'count', 'up', 'referral', false, NULL, NULL, false),
  ('active_partners', 'Активные партнёры', 'Parceiros ativos', 'v_partners', 'count', 'up', 'referral', false, NULL, NULL, false),
  ('cac', 'CAC, цена клиента', 'CAC, custo por cliente', 'v_channel_performance', 'cents', 'down', 'unit_economics', false, NULL, 10, false),
  ('roas', 'ROAS, выручка на R$ 1 рекламы', 'ROAS, faturamento por R$ 1 de anúncio', 'v_channel_performance', 'ratio', 'up', 'unit_economics', false, NULL, 10, false),
  ('margin_to_cac', 'Маржа одного заказа ÷ CAC', 'Margem de um pedido ÷ CAC', 'order_margins', 'ratio', 'up', 'unit_economics', false, 3, 10, true),
  ('payback_orders', 'Окупаемость клиента в заказах', 'Retorno do cliente em pedidos', NULL, 'ratio', 'down', 'unit_economics', false, NULL, 10, true),
  ('ltv', 'LTV, маржа клиента за всё время', 'LTV, margem do cliente no total', NULL, 'cents', 'up', 'unit_economics', false, NULL, 10, true),
  ('first_reply_minutes', 'Первый ответ клиенту, медиана', 'Primeira resposta ao cliente, mediana', NULL, 'minutes', 'down', 'operations', true, NULL, 10, false),
  ('installer_load_rate', 'Загрузка мастеров', 'Ocupação dos instaladores', NULL, 'percent', NULL, 'operations', true, NULL, 10, false),
  ('jobs_on_time_rate', 'Пунктуальность', 'Pontualidade', 'v_schedule', 'percent', 'up', 'operations', true, NULL, 10, false),
  ('rework_rate', 'Переделки по гарантии', 'Retrabalho em garantia', 'v_cases', 'percent', 'down', 'operations', true, NULL, 10, false),
  ('open_cases', 'Открытые кейсы', 'Casos abertos', 'v_cases', 'count', 'down', 'operations', false, NULL, NULL, false),
  ('task_completion_rate', 'Выполненные задачи', 'Tarefas concluídas', 'v_tasks', 'percent', 'up', 'operations', false, NULL, 10, false);
--> statement-breakpoint
-- The app reads the registry and never writes it.
REVOKE INSERT, UPDATE, DELETE ON metric_definitions FROM casaprumo_app;
--> statement-breakpoint
-- Who opens Metrics reads it, the owner and a manager; what the margin and the profit are counted
-- from is the owner's alone, as the figures (docs/BACKEND.md §4.5). The write policy admits no one
-- but the server, and the server has no write grant either.
ALTER TABLE metric_definitions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY metric_definitions_read ON metric_definitions FOR SELECT TO casaprumo_app
  USING (app_scope_in('owner', 'system') OR (app_scope_in('manager') AND NOT owner_only));
--> statement-breakpoint
CREATE POLICY metric_definitions_write ON metric_definitions FOR ALL TO casaprumo_app
  USING (app_scope_in('system'))
  WITH CHECK (app_scope_in('system'));
