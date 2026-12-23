import { describe, expect, it } from "vitest";
import { orders } from "@/demo/orders";
import { clientPartner, partners } from "@/demo/partners";
import {
  cancelLocally,
  commissionsOf,
  commissionTotals,
  correctLocally,
  demoCommissions,
  MAX_PER_PAYOUT,
  orderTotal,
  payLocally,
  payoutOf,
  preselected,
  selectedTotal,
  undoLocally,
  type PartnerCommission,
} from "./commissions";

const c = (patch: Partial<PartnerCommission>): PartnerCommission => ({
  id: "pc-1",
  partnerId: "p1",
  orderNumber: "#0100",
  baseCents: 45_000,
  rateBp: 1_000,
  amountCents: 4_500,
  status: "accrued",
  paidOn: null,
  method: null,
  payoutId: null,
  kind: "accrual",
  reason: null,
  ...patch,
});

describe("partner commissions on the card (B-42b)", () => {
  it("the demo accrues the paid orders of active partners with terms, as the server does", () => {
    const list = demoCommissions(partners, orders, clientPartner);
    expect(list).toEqual([
      expect.objectContaining({
        partnerId: "studio-linha",
        orderNumber: "#0130",
        baseCents: 70_000,
        rateBp: 1_000,
        amountCents: 7_000,
        status: "accrued",
      }),
    ]);
  });

  it("rounds once, half away from zero, like the server", () => {
    const partner = { ...partners[0]!, contract: { ...partners[0]!.contract!, commissionBp: 755 } };
    const [one] = demoCommissions([partner], orders, clientPartner);
    // 7,55 % of R$ 700,00 = R$ 52,85.
    expect(one?.amountCents).toBe(5_285);
  });

  it("totals what is due and what was paid; the chosen total counts accrued ones only", () => {
    const list = [
      c({ id: "a" }),
      c({ id: "b", amountCents: 3_398 }),
      c({ id: "p", status: "paid", amountCents: 1_000 }),
      c({ id: "x", status: "cancelled", amountCents: 9_999 }),
    ];
    expect(commissionTotals(list)).toEqual({ accruedCents: 7_898, paidCents: 1_000, accrued: 2 });
    expect(selectedTotal(list, new Set(["a", "p", "x"]))).toBe(4_500);
  });

  it("pays and cancels on the page only what is accrued", () => {
    const list = [c({ id: "a" }), c({ id: "p", status: "paid", paidOn: "2026-12-01", method: "pix" })];
    const paid = payLocally(list, new Set(["a", "p"]), "cash", "2026-12-07");
    expect(paid[0]).toMatchObject({ status: "paid", method: "cash", paidOn: "2026-12-07" });
    expect(paid[1]).toMatchObject({ method: "pix", paidOn: "2026-12-01" });
    expect(cancelLocally(paid, "a")[0]?.status).toBe("paid");
    expect(cancelLocally(list, "a")[0]?.status).toBe("cancelled");
  });

  it("lists one partner's commissions, newest order first", () => {
    const list = [
      c({ id: "1", orderNumber: "#0100" }),
      c({ id: "2", orderNumber: "#0142" }),
      c({ id: "3", partnerId: "p2" }),
    ];
    expect(commissionsOf(list, "p1").map((x) => x.id)).toEqual(["2", "1"]);
  });

  it("undoes a whole payout on the page: every order it paid is due again, nothing else", () => {
    const list = [c({ id: "a", orderNumber: "#0101" }), c({ id: "b", orderNumber: "#0100" }), c({ id: "z" })];
    const paid = payLocally(list, new Set(["a", "b"]), "pix", "2026-12-07");
    const payout = paid[0]!.payoutId!;
    expect(paid[1]!.payoutId).toBe(payout);
    expect(paid[2]!.payoutId).toBeNull();
    expect(payoutOf(paid, payout).map((x) => x.orderNumber)).toEqual(["#0100", "#0101"]);
    const undone = undoLocally(paid, payout);
    expect(undone.map((x) => x.status)).toEqual(["accrued", "accrued", "accrued"]);
    expect(undone[0]).toMatchObject({ method: null, paidOn: null, payoutId: null });
    expect(payoutOf(undone, payout)).toEqual([]);
  });

  it("picks every accrued commission when the card opens, up to the payout limit", () => {
    const many = Array.from({ length: MAX_PER_PAYOUT + 5 }, (_, i) => c({ id: `a${i}` }));
    expect(preselected(many).size).toBe(MAX_PER_PAYOUT);
    expect([...preselected([c({ id: "p", status: "paid" }), c({ id: "a" })])]).toEqual(["a"]);
  });

  it("a correction is a row of its own on the order; the order's total counts what is not cancelled", () => {
    const accrual = c({ id: "a", status: "paid", paidOn: "2026-12-01", method: "pix", payoutId: "x" });
    const list = correctLocally([accrual], accrual, -1_000, "  Desconto   combinado ", "k1");
    expect(list[0]).toBe(accrual);
    expect(list[1]).toMatchObject({
      id: "k1",
      kind: "correction",
      amountCents: -1_000,
      status: "accrued",
      payoutId: null,
      reason: "Desconto combinado",
    });
    expect(orderTotal(list, "#0100")).toBe(3_500);
    expect(orderTotal([...list, c({ id: "z", status: "cancelled", amountCents: 9_000 })], "#0100")).toBe(
      3_500,
    );
    expect(commissionTotals(list)).toEqual({ accruedCents: -1_000, paidCents: 4_500, accrued: 1 });
  });
});
