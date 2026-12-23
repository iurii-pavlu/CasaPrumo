/**
 * Keys of metrics a Goals key result can be bound to (`key_results.metric_binding`,
 * BACKEND §20.1). The metric registry with the full list comes with B-34.
 */

/** Count of partners with status active (Partners KR, S-19). */
export const ACTIVE_PARTNERS_METRIC = "active_partners";

/**
 * Share of leads that reach an agreed quote: the sprint's OMTM (`sprints.omtm_metric_key`).
 * The Goals funnel line goes under the objective whose KR is bound to the OMTM.
 */
export const LEAD_TO_AGREED_QUOTE_METRIC = "lead_to_agreed_quote";

/** Orders paid in the sprint (Orders KPI «Оплачено за спринт»). */
export const PAID_ORDERS_METRIC = "paid_orders";

/** Average ticket of the orders paid in the sprint, in centavos (Orders KPI «Средний чек»). */
export const AVERAGE_TICKET_METRIC = "average_ticket";

/** 5★ Google reviews received in the sprint (Goals KR «Отзывы 5★», B-26 records them). */
export const FIVE_STAR_REVIEWS_METRIC = "five_star_reviews";

/** Partners entered in Partners, any status (the preparation's list to contact, docs/OKR.md P1.3). */
export const LISTED_PARTNERS_METRIC = "listed_partners";

/** Leads of the sprint that came from Instagram Ads, repeats left out (docs/OKR.md S4.1, for the CAC). */
export const IG_ADS_LEADS_METRIC = "ig_ads_leads";

export const BOUND_METRICS = [
  PAID_ORDERS_METRIC,
  AVERAGE_TICKET_METRIC,
  LEAD_TO_AGREED_QUOTE_METRIC,
  FIVE_STAR_REVIEWS_METRIC,
  ACTIVE_PARTNERS_METRIC,
  LISTED_PARTNERS_METRIC,
  IG_ADS_LEADS_METRIC,
] as const;

export type BoundMetric = (typeof BOUND_METRICS)[number];

/** The unit each metric is counted in: a key result bound to it has this unit (B-51b). */
export const METRIC_UNITS: Readonly<Record<BoundMetric, "count" | "percent" | "moneyCents">> = {
  paid_orders: "count",
  average_ticket: "moneyCents",
  lead_to_agreed_quote: "percent",
  five_star_reviews: "count",
  active_partners: "count",
  listed_partners: "count",
  ig_ads_leads: "count",
};

export function isBoundMetric(key: string | null | undefined): key is BoundMetric {
  return (BOUND_METRICS as readonly string[]).includes(key ?? "");
}
