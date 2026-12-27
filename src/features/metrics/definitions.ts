/**
 * The metric registry (C-11, docs/BACKEND.md §20.1–§20.2): what each metric is
 * called, where its figure comes from, which way is good and on how few cases
 * it is not trusted. The table `metric_definitions` holds the same rows
 * (migration 0039; a test compares them): the server reads the table, the demo
 * set this list. To change a metric, change both in one PR.
 *
 * The keys are those of `query_metrics` (`src/server/reporting/metrics.ts`).
 * Key results were bound before the registry, so three of them store an older
 * name of the same metric: `metricOfGoal` gives the registry's key.
 */
import type { LocalizedText } from "@/demo/types";

export const metricStages = [
  "acquisition",
  "activation",
  "conversion",
  "revenue",
  "retention",
  "referral",
  "unit_economics",
  "operations",
] as const;
/** The AARRR stage, or the group of §20.2 that stands beside the funnel. */
export type MetricStage = (typeof metricStages)[number];

export const metricUnits = ["count", "cents", "percent", "ratio", "minutes"] as const;
export type MetricUnit = (typeof metricUnits)[number];

export interface MetricDefinition {
  key: string;
  name: LocalizedText;
  /** The reporting view or table the figure is counted from; null while nothing counts it. */
  formulaView: string | null;
  unit: MetricUnit;
  /** Null when neither more nor less is good by itself. */
  goodDirection: "up" | "down" | null;
  stage: MetricStage;
  /** Moves before the money does: the leading tiles of Metrics. */
  leading: boolean;
  /**
   * The norm of §20.2, in the metric's unit (centavos, percent). The company's
   * target ticket and the sprint's key result come before it where they exist.
   */
  target: number | null;
  /** Cases in the denominator below which the figure is grey; null for a plain count or sum. */
  minN: number | null;
  /** Margin and profit: the definition and the figure are the owner's alone (§4.5). */
  ownerOnly: boolean;
}

type Rest = Partial<Pick<MetricDefinition, "leading" | "target" | "minN" | "ownerOnly">>;

const define = <K extends string>(
  key: K,
  ru: string,
  pt: string,
  formulaView: string | null,
  unit: MetricUnit,
  goodDirection: MetricDefinition["goodDirection"],
  stage: MetricStage,
  rest: Rest = {},
): MetricDefinition & { key: K } => ({
  key,
  name: { ru, "pt-BR": pt },
  formulaView,
  unit,
  goodDirection,
  stage,
  leading: false,
  target: null,
  // §20.1: a share, an average or a multiple needs its cases; a count is its own.
  minN: null,
  ownerOnly: false,
  ...rest,
});

const few = { minN: 10 };
const owner = { ownerOnly: true };

// One line per metric reads as the table it is.
// prettier-ignore
export const metricRegistry = [
  // Acquisition
  define("dialogs_started", "Диалоги начаты", "Conversas iniciadas", "metric_events", "count", "up", "acquisition"),
  define("leads", "Заявки", "Pedidos de orçamento", "v_leads", "count", "up", "acquisition"),
  define("ad_spend", "Расход на рекламу", "Gasto com anúncios", "v_channel_performance", "cents", null, "acquisition"),
  define("cost_per_dialog", "Цена диалога", "Custo por conversa", null, "cents", "down", "acquisition", few),
  define("web_sessions", "Визиты на сайт", "Visitas ao site", null, "count", "up", "acquisition"),
  define("web_conversions", "Переходы с сайта в WhatsApp", "Cliques do site para o WhatsApp", null, "count", "up", "acquisition"),
  define("ai_mention_rate", "Ответы ИИ, где называют Casa Prumo", "Respostas de IA que citam a Casa Prumo", null, "percent", "up", "acquisition", few),
  // Activation
  define("dialog_to_lead_rate", "Диалог → заявка", "Conversa → pedido", "metric_events", "percent", "up", "activation", few),
  define("bot_completion_rate", "Бот довёл до WhatsApp", "Bot levou ao WhatsApp", null, "percent", "up", "activation", { ...few, leading: true }),
  define("bot_step_drop_rate", "Потери на шаге бота", "Perda por etapa do bot", null, "percent", "down", "activation", few),
  // Conversion
  define("quotes_sent", "Сметы отправлены", "Orçamentos enviados", "v_quotes", "count", "up", "conversion"),
  define("lead_to_quote_rate", "Заявка → смета отправлена", "Pedido → orçamento enviado", "v_leads", "percent", "up", "conversion", few),
  define("quote_within_hour_rate", "Смета отправлена за 1 час", "Orçamento enviado em até 1 hora", null, "percent", "up", "conversion", { ...few, leading: true }),
  define("quotes_agreed", "Сметы согласованы", "Orçamentos aprovados", "metric_events", "count", "up", "conversion"),
  define("lead_to_agreed_quote", "Заявка → согласованная смета", "Pedido → orçamento aprovado", "metric_events", "percent", "up", "conversion", { ...few, target: 25 }),
  define("agreed_to_paid_rate", "Согласовано → оплачено", "Aprovado → pago", "metric_events", "percent", "up", "conversion", few),
  define("quotes_refused", "Отказы от сметы по причинам", "Orçamentos recusados por motivo", null, "count", "down", "conversion"),
  // Revenue
  define("orders_paid", "Оплаченные заказы", "Pedidos pagos", "v_orders", "count", "up", "revenue"),
  define("revenue", "Выручка", "Faturamento", "v_orders", "cents", "up", "revenue"),
  define("avg_ticket", "Средний чек", "Ticket médio", "v_orders", "cents", "up", "revenue", { ...few, target: 75_000 }),
  define("order_margin", "Маржа заказа", "Margem do pedido", "order_margins", "cents", "up", "revenue", { ...few, ...owner }),
  define("order_margin_rate", "Маржа заказа, %", "Margem do pedido, %", "order_margins", "percent", "up", "revenue", { ...few, ...owner }),
  define("gross_margin", "Валовая маржа за месяц", "Margem bruta do mês", "v_pnl", "cents", "up", "revenue", owner),
  define("net_profit", "Прибыль за месяц", "Lucro do mês", "v_pnl", "cents", "up", "revenue", owner),
  // Retention and referral
  define("repeat_client_rate", "Повторные клиенты", "Clientes recorrentes", null, "percent", "up", "retention", few),
  define("referral_leads", "Заявки по рекомендации", "Pedidos por indicação", null, "count", "up", "referral"),
  define("reviews_5star", "Отзывы 5★", "Avaliações 5★", "v_reviews", "count", "up", "referral"),
  define("review_rate", "Оплачено → отзыв 5★", "Pago → avaliação 5★", "metric_events", "percent", "up", "referral", few),
  define("partner_orders", "Заказы от партнёров (B2B)", "Pedidos de parceiros (B2B)", null, "count", "up", "referral"),
  define("active_partners", "Активные партнёры", "Parceiros ativos", "v_partners", "count", "up", "referral"),
  // Unit economics
  define("cac", "CAC, цена клиента", "CAC, custo por cliente", "v_channel_performance", "cents", "down", "unit_economics", few),
  define("roas", "ROAS, выручка на R$ 1 рекламы", "ROAS, faturamento por R$ 1 de anúncio", "v_channel_performance", "ratio", "up", "unit_economics", few),
  define("margin_to_cac", "Маржа одного заказа ÷ CAC", "Margem de um pedido ÷ CAC", "order_margins", "ratio", "up", "unit_economics", { ...few, ...owner, target: 3 }),
  define("payback_orders", "Окупаемость клиента в заказах", "Retorno do cliente em pedidos", null, "ratio", "down", "unit_economics", { ...few, ...owner }),
  define("ltv", "LTV, маржа клиента за всё время", "LTV, margem do cliente no total", null, "cents", "up", "unit_economics", { ...few, ...owner }),
  // Operations
  define("first_reply_minutes", "Первый ответ клиенту, медиана", "Primeira resposta ao cliente, mediana", null, "minutes", "down", "operations", { ...few, leading: true }),
  define("installer_load_rate", "Загрузка мастеров", "Ocupação dos instaladores", null, "percent", null, "operations", { ...few, leading: true }),
  define("jobs_on_time_rate", "Пунктуальность", "Pontualidade", "v_schedule", "percent", "up", "operations", { ...few, leading: true }),
  define("rework_rate", "Переделки по гарантии", "Retrabalho em garantia", "v_cases", "percent", "down", "operations", { ...few, leading: true }),
  define("open_cases", "Открытые кейсы", "Casos abertos", "v_cases", "count", "down", "operations"),
  define("task_completion_rate", "Выполненные задачи", "Tarefas concluídas", "v_tasks", "percent", "up", "operations", few),
] as const satisfies readonly MetricDefinition[];

export type MetricKey = (typeof metricRegistry)[number]["key"];

const keys = new Set<string>(metricRegistry.map((m) => m.key));

export function isMetricKey(key: string): key is MetricKey {
  return keys.has(key);
}

/** Names key results stored before the registry (`src/server/goals/metric-keys.ts`). */
const goalNames = new Map<string, MetricKey>([
  ["paid_orders", "orders_paid"],
  ["average_ticket", "avg_ticket"],
  ["five_star_reviews", "reviews_5star"],
]);

/** The registry's key of the metric a key result or a sprint is bound to; null when unknown. */
export function metricOfGoal(binding: string): MetricKey | null {
  return goalNames.get(binding) ?? (isMetricKey(binding) ? binding : null);
}
