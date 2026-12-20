import { describe, expect, it } from "vitest";
import { company } from "@/demo/company";
import { financePeriods, ledgerEntries, unmatchedPix } from "@/demo/finance";
import { clients, orders } from "@/demo/orders";
import type { Order } from "@/demo/types";
import { breakdown, pnlTotals, UNALLOCATED } from "./logic";
import {
  matchCandidates,
  matchUnmatchedPix,
  orderBalance,
  replaceEntries,
  serverMatchCandidates,
} from "./unmatched";

const order = (number: string): Order => orders.find((o) => o.number === number)!;
const describeMatch = () => ({ ru: "Оплата заказа · Juliana", "pt-BR": "Pagamento do pedido · Juliana" });
const [js, rm] = unmatchedPix;

describe("unmatched Pix seed", () => {
  it("points at income already in the ledger, without an order", () => {
    for (const pix of unmatchedPix) {
      const entry = ledgerEntries.find((e) => e.id === pix.ledgerEntryId);
      expect(entry, pix.id).toMatchObject({ type: "income", method: "pix" });
      expect(entry?.orderNumber).toBeUndefined();
      expect(pix.receivedAt.slice(0, 10)).toBe(entry?.date);
    }
  });
});

describe("matchCandidates", () => {
  it("lists open orders that can take the amount, the payer's initial first", () => {
    const list = matchCandidates(35_000, js.payerMasked, orders, clients, ledgerEntries);
    expect(list.map((c) => c.order.number)).toEqual(["#0145", "#0142", "#0143", "#0144", "#0146"]);
    expect(list[0]).toMatchObject({ initialMatches: true, paidCents: 0, remainingCents: 98_000 });
    // The measurement visit already paid on #0143 lowers what is owed.
    expect(list.find((c) => c.order.number === "#0143")?.remainingCents).toBe(81_000);
    expect(matchCandidates(47_600, rm.payerMasked, orders, clients, ledgerEntries)[0].order.number).toBe(
      "#0146",
    );
  });

  it("never offers paid, lost or unquoted orders", () => {
    const numbers = matchCandidates(100, "X", orders, clients, ledgerEntries).map((c) => c.order.number);
    for (const o of orders.filter((o) => ["paid", "lost", "new_lead"].includes(o.status))) {
      expect(numbers).not.toContain(o.number);
    }
  });
});

describe("serverMatchCandidates (B-25c)", () => {
  const state = (orderId: string, finalCents: number, confirmedCents: number) => ({
    orderId,
    stage: "due" as const,
    finalCents,
    confirmedCents,
    dueCents: finalCents - confirmedCents,
  });

  it("offers only the orders the server says may take money, where the Pix fits, with the server's figures", () => {
    const payments = {
      "#0142": state("id-42", 98_000, 0),
      "#0143": state("id-43", 90_000, 70_000),
      "#0145": state("id-45", 98_000, 60_000),
    };
    const list = serverMatchCandidates(35_000, js.payerMasked, orders, clients, payments);
    // #0143 owes R$ 200,00 only; #0144 and #0146 are not payable on the server, whatever the ledger says.
    expect(list.map((c) => c.order.number)).toEqual(["#0145", "#0142"]);
    expect(list[0]).toMatchObject({
      initialMatches: true,
      paidCents: 60_000,
      remainingCents: 38_000,
      totalCents: 98_000,
      server: { orderId: "id-45", dueCents: 38_000 },
    });
    expect(serverMatchCandidates(35_000, "X", orders, clients, {})).toEqual([]);
  });
});

describe("matchUnmatchedPix", () => {
  const match = (role: Parameters<typeof matchUnmatchedPix>[0] = "owner", ledger = ledgerEntries) =>
    matchUnmatchedPix(role, js, order("#0145"), ledger, "owner", company.now, describeMatch);

  it("updates the same income entry and never adds a second income", () => {
    const { entry, pix, balance } = match();
    expect(entry).toMatchObject({
      id: "le-17",
      date: "2026-12-04",
      type: "income",
      amountCents: 35_000,
      orderNumber: "#0145",
      cityId: "balneario-camboriu",
    });
    expect(pix).toMatchObject({ id: "um-01", resolvedBy: "owner", resolvedAt: company.now });
    expect(balance).toMatchObject({ paidCents: 35_000, remainingCents: 63_000 });

    const after = replaceEntries(ledgerEntries, { [entry.id]: entry });
    expect(after).toHaveLength(ledgerEntries.length);
    expect(after.filter((e) => e.id === "le-17")).toHaveLength(1);
    expect(pnlTotals(after, financePeriods.week)).toEqual(pnlTotals(ledgerEntries, financePeriods.week));
    expect(pnlTotals(after, financePeriods.week).incomeCents).toBe(487_000);
    expect(orderBalance(order("#0145"), after).paidCents).toBe(35_000);

    const unallocated = (ledger: typeof ledgerEntries) =>
      breakdown(ledger, "city", financePeriods.week).find((r) => r.key === UNALLOCATED)?.incomeCents ?? 0;
    expect(unallocated(ledgerEntries) - unallocated(after)).toBe(35_000);
  });

  it("is owner-only, in the data layer", () => {
    for (const role of ["accountant", "manager", "installer", "contractor"] as const) {
      expect(() => match(role), role).toThrow(/cannot match/);
    }
  });

  it("refuses a second match of the same payment", () => {
    const { pix, entry } = match();
    const after = replaceEntries(ledgerEntries, { [entry.id]: entry });
    expect(() =>
      matchUnmatchedPix("owner", pix, order("#0142"), after, "owner", company.now, describeMatch),
    ).toThrow(/already matched/);
    expect(() =>
      matchUnmatchedPix("owner", js, order("#0142"), after, "owner", company.now, describeMatch),
    ).toThrow(/already linked/);
  });

  it("refuses closed orders and payments larger than what is owed", () => {
    expect(() =>
      matchUnmatchedPix("owner", js, order("#0131"), ledgerEntries, "owner", company.now, describeMatch),
    ).toThrow(/not open/);
    const first = matchUnmatchedPix(
      "owner",
      rm,
      order("#0146"),
      ledgerEntries,
      "owner",
      company.now,
      describeMatch,
    );
    expect(first.balance.remainingCents).toBe(33_400);
    const after = replaceEntries(ledgerEntries, { [first.entry.id]: first.entry });
    expect(() =>
      matchUnmatchedPix("owner", js, order("#0146"), after, "owner", company.now, describeMatch),
    ).toThrow(/more than/);
  });
});
