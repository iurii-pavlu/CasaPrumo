import { describe, expect, it } from "vitest";
import { followUps } from "@/demo/leads";
import { orders } from "@/demo/orders";
import { followUpQueue, markReplied, markSent } from "./follow-ups";

const today = "2026-12-07";

describe("follow-up queue", () => {
  it("shows Carlos's last reminder today and Ana's later", () => {
    const q = followUpQueue(followUps, orders, today);
    expect(q.today.map((f) => f.id)).toEqual(["fu-0143-72"]);
    expect(q.pendingToday).toBe(1);
    expect(q.upcoming.map((f) => f.id)).toEqual(["fu-0142-24", "fu-0142-72"]);
  });

  it("keeps a handled item on today's list, not as pending", () => {
    const sent = markSent(followUps, "fu-0143-72");
    expect(sent.find((f) => f.id === "fu-0143-72")?.status).toBe("sent_marked");
    const q = followUpQueue(sent, orders, today, new Set(["fu-0143-72"]));
    expect(q.today.map((f) => f.id)).toEqual(["fu-0143-72"]);
    expect(q.pendingToday).toBe(0);
  });

  it("cancels every pending follow-up of an order when the client answers", () => {
    const replied = markReplied(followUps, "#0142");
    expect(replied.filter((f) => f.orderNumber === "#0142").map((f) => f.status)).toEqual([
      "cancelled",
      "cancelled",
    ]);
    expect(replied.find((f) => f.id === "fu-0143-72")?.status).toBe("pending");
    expect(followUpQueue(replied, orders, today).upcoming).toEqual([]);
  });

  it("drops follow-ups of orders that no longer wait for an answer", () => {
    const moved = orders.map((o) => (o.number === "#0143" ? { ...o, status: "lost" as const } : o));
    expect(followUpQueue(followUps, moved, today).today).toEqual([]);
  });
});
