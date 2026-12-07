import { describe, expect, it } from "vitest";
import { clients, orders } from "@/demo/orders";
import { applyMove, collapsedPaid, matchesQuery, moveStep, percent } from "./logic";

describe("orders pipeline rules", () => {
  it("asks for a refusal reason when moving to lost and an override when moving to paid", () => {
    expect(moveStep("quote_sent", "quote_sent")).toBe("none");
    expect(moveStep("new_lead", "quote_sent")).toBe("move");
    expect(moveStep("quote_sent", "lost")).toBe("refusalReason");
    expect(moveStep("job_scheduled", "paid")).toBe("paidOverride");
  });

  it("moves one order and clears stale move details", () => {
    const lost = applyMove(orders, "#0142", "lost", { refusalReason: "too_expensive" });
    expect(lost.find((o) => o.number === "#0142")).toMatchObject({
      status: "lost",
      refusalReason: "too_expensive",
    });
    const back = applyMove(lost, "#0142", "quote_sent");
    expect(back.find((o) => o.number === "#0142")?.refusalReason).toBeUndefined();
    expect(back.filter((o) => o.status === "lost")).toHaveLength(2);
  });

  it("finds orders by name without accents, job in either language and phone digits", () => {
    const ana = orders.find((o) => o.number === "#0142")!;
    const anaClient = clients.find((c) => c.id === ana.clientId);
    expect(matchesQuery(ana, anaClient, "ana rib")).toBe(true);
    expect(matchesQuery(ana, anaClient, "trilhos")).toBe(true);
    expect(matchesQuery(ana, anaClient, "2218")).toBe(true);
    expect(matchesQuery(ana, anaClient, "atlantico", "Ed. Atlântico Sul")).toBe(true);
    expect(matchesQuery(ana, anaClient, "carlos")).toBe(false);
    expect(matchesQuery(ana, anaClient, "  ")).toBe(true);
  });

  it("collapses the paid column to the latest order", () => {
    const paid = orders.filter((o) => o.status === "paid");
    const { shown, hidden } = collapsedPaid(paid, false);
    expect(shown.map((o) => o.number)).toEqual(["#0131"]);
    expect(hidden).toBe(6);
    expect(collapsedPaid(paid, true).shown).toHaveLength(7);
  });

  it("rounds percentages and has none without data", () => {
    expect(percent(5, 14)).toBe(36);
    expect(percent(1, 0)).toBeNull();
  });
});
