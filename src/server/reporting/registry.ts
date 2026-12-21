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
    row: "order: number, city, status, services of its latest quote, scheduled, amount, confirmed money, payment status, paid, review status, lost reason, installers",
    roles: ["owner", "manager", "installer"],
    period: "created_at",
    task: "B-41a",
  },
  {
    name: "v_quotes",
    row: "quote and its items: order number, city, price step, subtotal, modifiers, travel fee, total, target ok, sent, valid until, response, refusal reason",
    roles: ["owner", "manager"],
    period: "created_at",
    task: "B-41a",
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
