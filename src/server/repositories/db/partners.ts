/**
 * Partners from PostgreSQL (B-06b): partners, the clients each brought
 * (`clients.partner_id`) and, through the Finance repository, their orders
 * and the ledger income for them, in the shapes the Phase A Partners screens
 * read (`PartnersData`). The terms note has no column of its own yet: the
 * owner's note is `partners.notes`, kept in one language as typed.
 */
import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { Partner } from "@/demo/partners";
import type { CommissionMethod, PartnerCommission } from "@/features/partners/commissions";
import type { PartnersData } from "@/features/partners/data";
import type { DbExecutor } from "@/server/audit/types";
import { ACTIVE_PARTNERS_METRIC } from "@/server/goals/metric-keys";
import { loadFinanceData, loadOverpayments } from "./finance";
import { loadSprintObjectives } from "./goals";
import { citySlugs, displayPhone, localDate, orderNumber, typed } from "./shared";

export interface PartnersLoadOptions {
  /**
   * The partner's commission rate is the owner's (B-42): only the owner's page
   * carries it; anyone else gets the terms without it (`commissionBp: null`).
   * Defaults to false, so a caller that forgets leaks nothing.
   */
  rates?: boolean;
}

export async function loadPartnersData(
  db: DbExecutor,
  now: Date = new Date(),
  options: PartnersLoadOptions = {},
): Promise<PartnersData> {
  const finance = await loadFinanceData(db);
  const cities = await citySlugs(db);
  const rows = await db
    .select()
    .from(schema.partners)
    .where(isNull(schema.partners.deletedAt))
    .orderBy(asc(schema.partners.createdAt), asc(schema.partners.name));
  const partners: Partner[] = rows.map((p) => ({
    id: p.id,
    name: p.name,
    type: p.type,
    status: p.status,
    cityId: (p.cityId && cities.get(p.cityId)) || null,
    contactName: p.contactName ?? "",
    phoneMasked: p.phoneE164 ? displayPhone(p.phoneE164) : "—",
    contract: p.contractSince
      ? {
          since: p.contractSince,
          commissionBp: options.rates === true ? p.commissionBp : null,
          b2bPrices: p.b2bPrices,
          note: typed(""),
        }
      : null,
    note: typed(p.notes ?? ""),
  }));

  const brought = await db
    .select({ clientId: schema.clients.id, partnerId: schema.clients.partnerId })
    .from(schema.clients)
    .where(and(isNull(schema.clients.deletedAt), isNotNull(schema.clients.partnerId)));
  const clientPartner = Object.fromEntries(brought.map((c) => [c.clientId, c.partnerId!]));

  // The current sprint's KR bound to the active-partner count, if there is one.
  const keyResults = (await loadSprintObjectives(db, now)).flatMap((o) => o.keyResults);
  const [bound] =
    keyResults.length === 0
      ? []
      : await db
          .select({ id: schema.keyResults.id })
          .from(schema.keyResults)
          .where(
            and(
              inArray(
                schema.keyResults.id,
                keyResults.map((kr) => kr.id),
              ),
              eq(schema.keyResults.metricBinding, ACTIVE_PARTNERS_METRIC),
            ),
          )
          .orderBy(asc(schema.keyResults.position))
          .limit(1);
  const target = bound ? keyResults.find((kr) => kr.id === bound.id)?.target : undefined;

  // Row security leaves the list empty for anyone but the owner and the accountant (B-42).
  const commissionRows = await db
    .select({
      id: schema.partnerCommissions.id,
      partnerId: schema.partnerCommissions.partnerId,
      number: schema.orders.number,
      baseCents: schema.partnerCommissions.baseCents,
      rateBp: schema.partnerCommissions.rateBp,
      amountCents: schema.partnerCommissions.amountCents,
      status: schema.partnerCommissions.status,
      method: schema.partnerCommissions.method,
      paidOn: schema.ledgerEntries.date,
      payoutId: schema.partnerCommissions.ledgerEntryId,
      kind: schema.partnerCommissions.kind,
      reason: schema.partnerCommissions.reason,
    })
    .from(schema.partnerCommissions)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.partnerCommissions.orderId))
    .leftJoin(schema.ledgerEntries, eq(schema.ledgerEntries.id, schema.partnerCommissions.ledgerEntryId))
    .orderBy(asc(schema.orders.number), asc(schema.partnerCommissions.createdAt));
  const commissions: PartnerCommission[] = commissionRows.map((c) => ({
    id: c.id,
    partnerId: c.partnerId,
    orderNumber: orderNumber(c.number),
    baseCents: c.baseCents,
    rateBp: c.rateBp,
    amountCents: c.amountCents,
    status: c.status,
    paidOn: c.paidOn,
    method: (c.method as CommissionMethod | null) ?? null,
    payoutId: c.payoutId,
    kind: c.kind,
    reason: c.reason,
  }));

  return {
    partners,
    clientPartner,
    orders: finance.orders,
    clients: finance.clients,
    ledger: finance.ledger,
    partnersTarget: target ?? null,
    commissions,
    // S1e-2f: the partners' overpayments, for the owner to withhold or waive on the partner card.
    ...(options.rates === true && {
      overpayments: (await loadOverpayments(db, now)).filter((o) => o.kind === "partner"),
    }),
    onServer: true,
    today: localDate(now),
  };
}
