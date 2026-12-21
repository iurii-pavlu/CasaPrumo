import { describe, expect, it } from "vitest";
import { orders } from "@/demo/orders";
import { clientPartner, partners } from "@/demo/partners";
import {
  cancelLocally,
  commissionsOf,
  commissionTotals,
  demoCommissions,
  payLocally,
  selectedTotal,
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
});
