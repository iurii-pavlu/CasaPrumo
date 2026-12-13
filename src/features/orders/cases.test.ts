import { describe, expect, it } from "vitest";
import { caseSlaHours, serviceCases } from "@/demo/cases";
import { company } from "@/demo/company";
import { orders } from "@/demo/orders";
import { caseWhatsAppText, markAnswered, openCaseCount, resolveCase, slaState, sortCases } from "./cases";

const now = company.now;

describe("cases", () => {
  it("has one open case, Rafael's complaint, past its 24 h answer time", () => {
    expect(openCaseCount(serviceCases)).toBe(1);
    const rafael = serviceCases.find((c) => c.id === "case-rafael")!;
    expect(slaState(rafael, now)).toBe("overdue");
    expect(Date.parse(rafael.slaDueAt) - Date.parse(rafael.openedAt)).toBe(
      caseSlaHours.complaint * 3_600_000,
    );
  });

  it("ties every case to a paid order of the same client and city", () => {
    for (const c of serviceCases) {
      const order = orders.find((o) => o.number === c.orderNumber);
      expect(order?.clientId).toBe(c.clientId);
      expect(order?.cityId).toBe(c.cityId);
      expect(order?.status).toBe("paid");
      expect(Date.parse(c.slaDueAt) - Date.parse(c.openedAt)).toBe(caseSlaHours[c.type] * 3_600_000);
    }
  });

  it("turns amber within 6 hours and green before that", () => {
    const due = "2026-12-08T12:00:00-03:00";
    expect(slaState({ status: "open", slaDueAt: due }, "2026-12-08T07:00:00-03:00")).toBe("dueSoon");
    expect(slaState({ status: "open", slaDueAt: due }, "2026-12-08T05:00:00-03:00")).toBe("ok");
    expect(slaState({ status: "in_progress", slaDueAt: due }, "2026-12-09T05:00:00-03:00")).toBe("answered");
  });

  it("answering moves the case to in progress and logs it; closing needs a resolution", () => {
    const answered = markAnswered(serviceCases, "case-rafael", now);
    const rafael = answered.find((c) => c.id === "case-rafael")!;
    expect(rafael.status).toBe("in_progress");
    expect(rafael.timeline.at(-1)?.at).toBe(now);
    expect(openCaseCount(answered)).toBe(1);

    expect(resolveCase(answered, "case-rafael", "   ", now)).toEqual(answered);
    const closed = resolveCase(answered, "case-rafael", "Карниз поднят на 3 см", now);
    expect(closed.find((c) => c.id === "case-rafael")).toMatchObject({
      status: "resolved",
      resolvedAt: now,
      resolution: { ru: "Карниз поднят на 3 см" },
    });
    expect(openCaseCount(closed)).toBe(0);
  });

  it("lists open cases before closed ones", () => {
    expect(sortCases([...serviceCases].reverse()).map((c) => c.id)).toEqual(["case-rafael", "case-mariana"]);
  });

  it("writes the client message in Portuguese with the first name", () => {
    expect(caseWhatsAppText("complaint", "Rafael")).toMatch(/^Olá, Rafael! .*sem nenhum custo/);
    expect(caseWhatsAppText("warranty", "Mariana")).toContain("garantia");
  });
});
