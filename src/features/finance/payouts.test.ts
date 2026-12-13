import { describe, expect, it } from "vitest";
import { company } from "@/demo/company";
import { payouts, type Payout } from "@/demo/finance";
import { installerProfile } from "@/demo/installer";
import { daysUntil, markPayoutPaid, payoutTotals } from "./payouts";

const describe0 = () => ({ ru: "Выплата", "pt-BR": "Repasse" });
const december = payouts[0];

describe("payouts", () => {
  it("is the same record the installer sees in his app (R$ 2.420 on 05/01)", () => {
    expect(december.accruedCents).toBe(242_000);
    expect(december.jobs).toBe(installerProfile.monthlyTarget.done);
    expect(installerProfile.payout).toEqual({ accruedCents: 242_000, nextPayoutDate: "2027-01-05" });
  });

  it("sums what is due and finds the next payout day", () => {
    expect(payoutTotals(payouts)).toEqual({ dueCents: 242_000, paidCents: 0, nextDueDate: "2027-01-05" });
    expect(payoutTotals([])).toEqual({ dueCents: 0, paidCents: 0, nextDueDate: null });
  });

  it("marks a payout paid and books the expense on the payout day", () => {
    const { payout, entry } = markPayoutPaid(
      "owner",
      december,
      { paidOn: company.today, method: "pix", proof: true },
      describe0,
    );
    expect(payout).toMatchObject({ status: "paid", paidOn: "2026-12-07", method: "pix", proof: true });
    expect(entry).toEqual({
      date: "2026-12-07",
      type: "expense",
      category: "payouts",
      amountCents: 242_000,
      method: "pix",
      description: describe0(),
      receipt: true,
      personId: "installer-1",
    });
    expect(payoutTotals([payout])).toEqual({ dueCents: 0, paidCents: 242_000, nextDueDate: null });
  });

  it("never pays the same payout twice", () => {
    const { payout } = markPayoutPaid(
      "owner",
      december,
      { paidOn: "2026-12-07", method: "pix", proof: false },
      describe0,
    );
    expect(() =>
      markPayoutPaid("owner", payout, { paidOn: "2026-12-08", method: "pix", proof: false }, describe0),
    ).toThrow(/already paid/);
  });

  it("lets only the owner mark a payout paid", () => {
    for (const role of ["accountant", "manager", "installer", "contractor"] as const) {
      expect(() =>
        markPayoutPaid(role, december, { paidOn: "2026-12-07", method: "pix", proof: true }, describe0),
      ).toThrow(/cannot mark payouts paid/);
    }
  });

  it("refuses an empty payout", () => {
    const empty: Payout = { ...december, accruedCents: 0 };
    expect(() =>
      markPayoutPaid("owner", empty, { paidOn: "2026-12-07", method: "pix", proof: false }, describe0),
    ).toThrow();
  });

  it("counts days to the payout", () => {
    expect(daysUntil("2026-12-07", "2027-01-05")).toBe(29);
    expect(daysUntil("2026-12-07", "2026-12-07")).toBe(0);
    expect(daysUntil("2026-12-07", "2026-12-01")).toBe(-6);
  });
});
