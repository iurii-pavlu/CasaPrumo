/**
 * The agents' reporting views (docs/BACKEND.md §11.1): what each view holds and
 * which roles may read it. The grants of migration 0023 say the same (a test
 * compares them); `runSqlReadonly` runs a query as the requester's agent role,
 * so PostgreSQL itself refuses a view the role may not read, and the tables'
 * row-level security limits the rows to the requester's own scope.
 */
import type { Role } from "@/demo/types";

export interface ReportingView {
  /** Name in the schema `reporting`. */
  name: string;
  /** One row per … (for the agent's prompt). */
  row: string;
  /** Roles whose agent role may read it. */
  roles: readonly Role[];
  /** Column to filter by period. */
  period: string;
  /** The task that built it. */
  task: string;
}

export const REPORTING_SCHEMA = "reporting";

export const reportingViews: readonly ReportingView[] = [
  {
    name: "v_leads",
    row: "lead: first message, day, source, channel, campaign code, city, status, order number, first quote sent and minutes to it",
    roles: ["owner", "manager"],
    period: "first_message_at",
    task: "B-41a",
  },
  {
    name: "v_follow_ups",
    row: "follow-up of a sent quote: order number, city, kind, due, status, marked sent, cancelled, client answered",
    roles: ["owner", "manager"],
    period: "due_at",
    task: "B-41a",
  },
  {
    name: "v_clients_agg",
    row: "client without contact data: city, channel, source, partner, orders, paid orders, paid revenue, last order, consent",
    roles: ["owner", "manager"],
    period: "created_at",
    task: "B-41a",
  },
  {
    name: "v_orders",
    row: "order: number, city, status, services of its latest quote, scheduled, amount, money received (confirmed payments less refunds), payment status, paid, review status, lost reason, installers",
    roles: ["owner", "manager", "installer"],
    period: "created_at",
    task: "B-41a",
  },
  {
    name: "v_quotes",
    row: "quote and its items: order number, city, price step, subtotal, modifiers, travel fee, total, minimum top-up, target ok, sent, valid until, response, refusal reason",
    roles: ["owner", "manager"],
    period: "created_at",
    task: "B-41a",
  },
  {
    name: "v_price_test",
    row: "price step × São Paulo week: quotes sent, accepted, conversion percent, average ticket of the accepted",
    roles: ["owner", "manager"],
    period: "week",
    task: "B-41a",
  },
  {
    name: "v_partners",
    row: "partner: type, city, status, contract since, clients, orders, paid orders, paid revenue; commission rate and commission due (accrued, not yet paid, with corrections and top-ups) for the owner only",
    roles: ["owner", "manager"],
    period: "created_at",
    task: "B-41a",
  },
  {
    name: "v_okr_progress",
    row: "key result: sprint, objective, label, unit, target, current value, score, confidence, metric binding, last check-in, whether the sprint is a preparation (never counted for the launch of cities) and whether the key result waits as «later» (outside every score)",
    roles: ["owner", "manager"],
    period: "starts_on",
    task: "B-41a",
  },
  {
    name: "v_tasks",
    row: "task: due date, assignee and role, title, key result, status, source (manual or Planner draft), done; each person sees own tasks, the owner all",
    roles: ["owner", "manager", "installer", "contractor", "accountant"],
    period: "due_date",
    task: "B-41a",
  },
  {
    name: "v_schedule",
    row: "job slot: scheduled, day, city, installer, order number, planned minutes, started, finished",
    roles: ["owner", "manager", "installer"],
    period: "scheduled_at",
    task: "B-41a",
  },
  {
    name: "v_worker_stats",
    row: "installer × São Paulo month: jobs done and started, on time, paid orders, revenue, average ticket, warranty cases, average stars",
    roles: ["owner", "installer"],
    period: "month",
    task: "B-41a",
  },
  {
    name: "v_cases",
    row: "service case: type, order number, city, opened, SLA due, status, overdue now, resolved",
    roles: ["owner", "manager"],
    period: "opened_at",
    task: "B-41a",
  },
  {
    name: "v_reviews",
    row: "review: platform, stars, received, order number, city, masked author",
    roles: ["owner", "manager"],
    period: "received_at",
    task: "B-41a",
  },
  {
    name: "v_broadcasts",
    row: "prepared or sent wa.me message: kind, template, campaign, status, opened, marked sent, order number; client name only with consent to mailings",
    roles: ["owner", "manager"],
    period: "created_at",
    task: "B-41a",
  },
  {
    name: "v_stock",
    row: "inventory item: code, name, unit, on hand, minimum, below minimum, used on jobs, jobs, installers, cost (owner and manager), last movement",
    roles: ["owner", "manager", "installer"],
    period: "last_movement_at",
    task: "B-41a",
  },
  {
    name: "v_tools",
    row: "tool handed out: tool, serial, holder, issued, returned",
    roles: ["owner", "manager", "installer"],
    period: "issued_at",
    task: "B-41a",
  },
  {
    name: "v_files",
    row: "file metadata: entity, kind, type, size, EXIF stripped, created (no key or link)",
    roles: ["owner", "manager"],
    period: "created_at",
    task: "B-41a",
  },
  {
    name: "v_payments",
    row: "payment: order number, city, method, amount, status, paid, day, matched to an order, payer name as the bank masks it, refunded (the part of the amount given back; amount less refunded is what the payment holds)",
    roles: ["owner", "accountant"],
    period: "paid_at",
    task: "B-41b",
  },
  {
    name: "v_unmatched_payments",
    row: "Pix not matched to an order: amount, paid, day, reason, resolved, order number once resolved, refunded (the part of the amount sent back)",
    roles: ["owner", "accountant"],
    period: "paid_at",
    task: "B-41b",
  },
  {
    name: "v_expenses",
    row: "ledger expense: date, category, amount, method, order number, city (no description)",
    roles: ["owner", "accountant"],
    period: "date",
    task: "B-41b",
  },
  {
    name: "v_pnl",
    row: "month × city on a cash basis: income, expenses, investments, profit, expenses by category, gross margin of the orders paid that month",
    roles: ["owner"],
    period: "month",
    task: "B-41b",
  },
  {
    name: "v_payroll",
    row: "payout: person, role, pay model, period, due, amount, status, paid, method",
    roles: ["owner"],
    period: "period_end",
    task: "B-41b",
  },
  {
    name: "v_audit",
    row: "journal entry: seq, time, day, actor type and role, section, action, entity type, channel, summary, result, error code (no diff or IP)",
    roles: ["owner"],
    period: "occurred_at",
    task: "B-41b",
  },
  {
    name: "v_backups",
    row: "backup run or restore test: kind, started, finished, duration, size, status",
    roles: ["owner"],
    period: "started_at",
    task: "B-41b",
  },
  {
    name: "v_channel_performance",
    row: "São Paulo day × channel (lead source) × campaign code × city: ad spend (empty where none was entered), dialogs, leads, quotes sent, agreed, orders paid and their agreed amount; every column adds up. CAC = sum(spend_cents) / sum(paid) and ROAS = sum(revenue_cents) / sum(spend_cents) over the rows asked about, never an average of daily ratios; a city empty on a spend row is a campaign of every city",
    roles: ["owner", "manager"],
    period: "day",
    task: "C-07",
  },
  {
    name: "v_contractor_stats",
    row: "ads contractor's campaign × São Paulo day: contractor, campaign code and name, channel (meta, google_ads, google_maps, other), the campaign's city (empty: every city), active, ad spend (empty where none was entered), dialogs, leads, quotes sent, agreed, orders paid and their agreed amount; every column adds up. CAC = sum(spend_cents) / sum(paid), ROAS = sum(revenue_cents) / sum(spend_cents); a contractor sees own campaigns only",
    roles: ["owner", "contractor"],
    period: "day",
    task: "C-15",
  },
];

/** The PostgreSQL role an agent of `role` runs as. */
export function agentRoleOf(role: Role): string {
  return `casaprumo_agent_${role}`;
}

/** The views a role may read. */
export function viewsFor(role: Role): ReportingView[] {
  return reportingViews.filter((v) => v.roles.includes(role));
}
