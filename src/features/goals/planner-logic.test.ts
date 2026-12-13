import { describe, expect, it } from "vitest";
import { aiUsageDays } from "@/demo/ai-usage";
import { company } from "@/demo/company";
import { objectives } from "@/demo/goals";
import { fridayReview, plannerPlan } from "@/demo/goals-planner";
import { orders } from "@/demo/orders";
import { averageTicketCents, paidOrdersInSprint } from "@/demo/selectors";
import { roles } from "@/lib/permissions";
import {
  approveAll,
  decideDraft,
  reviewCheckInAudit,
  approvedTasks,
  deltaTone,
  draftRows,
  formatKrAmount,
  formatKrChange,
  isInWeek,
  orderKrWeekValues,
  pendingCount,
  plannerRunCostCents,
} from "./planner-logic";

const drafts = plannerPlan.drafts;
const yesNo = { yes: "да", no: "нет" };
const krIds = new Set(objectives.flatMap((o) => o.keyResults.map((kr) => kr.id)));

describe("plan draft demo data", () => {
  it("every draft moves a real KR and is due inside the planning week", () => {
    for (const d of drafts) {
      expect(krIds.has(d.krId)).toBe(true);
      expect(isInWeek(d.dueDate, plannerPlan.week)).toBe(true);
    }
  });
});

describe("decisions", () => {
  it("all drafts start pending and nothing reaches Goals", () => {
    expect(pendingCount(drafts, {})).toBe(drafts.length);
    expect(approvedTasks(drafts, {})).toEqual([]);
  });

  it("approved drafts become not-started Planner tasks on Goals; rejected ones do not", () => {
    const tasks = approvedTasks(drafts, { pd1: { status: "approved" }, pd2: { status: "rejected" } });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      id: "planner-pd1",
      assigneeId: "owner",
      krId: "kr5",
      status: "todo",
      source: "planner",
    });
  });

  it("an edit changes title, KR and due day of the task that reaches Goals", () => {
    const edit = { title: "Позвонить в Studio Linha", krId: "kr4", dueDate: "2026-12-09" };
    const [row] = draftRows(drafts, { pd1: { status: "pending", edit } });
    expect(row).toMatchObject({ krId: "kr4", dueDate: "2026-12-09", edited: true, status: "pending" });
    expect(row.title["pt-BR"]).toBe("Позвонить в Studio Linha");
    const [task] = approvedTasks(drafts, { pd1: { status: "approved", edit } });
    expect(task.title.ru).toBe("Позвонить в Studio Linha");
    expect(task.krId).toBe("kr4");
  });

  it("approve all approves pending drafts, keeps edits and leaves rejected ones", () => {
    const edit = { title: "x", krId: "kr1", dueDate: "2026-12-08" };
    const { decisions: next, audit } = approveAll("owner", drafts, {
      pd2: { status: "rejected" },
      pd3: { status: "pending", edit },
    });
    expect(next.pd2.status).toBe("rejected");
    expect(next.pd3).toEqual({ status: "approved", edit });
    expect(pendingCount(drafts, next)).toBe(0);
    expect(approvedTasks(drafts, next)).toHaveLength(drafts.length - 1);
    expect(audit.map((a) => a.entity.id)).toEqual(["pd1", "pd3", "pd4", "pd5"]);
    expect(audit.every((a) => a.action === "approve" && a.section === "goals")).toBe(true);
  });
});

describe("owner-only changes and journal entries (BACKEND §1 rules 7–8)", () => {
  it("only the owner can approve, reject, edit or approve all", () => {
    for (const role of roles.filter((r) => r !== "owner")) {
      expect(() => decideDraft(role, drafts, {}, "pd1", { status: "approved" }, krIds), role).toThrow();
      expect(() => approveAll(role, drafts, {}), role).toThrow();
      expect(() => reviewCheckInAudit(role, ["kr1"]), role).toThrow();
    }
  });

  it("each decision returns its journal entry", () => {
    const approved = decideDraft("owner", drafts, {}, "pd1", { status: "approved" }, krIds);
    expect(approved.decisions.pd1).toEqual({ status: "approved" });
    expect(approved.audit).toEqual({
      section: "goals",
      action: "approve",
      entity: { type: "ai_draft", id: "pd1" },
      change: "approved",
    });
    const rejected = decideDraft("owner", drafts, {}, "pd2", { status: "rejected" }, krIds);
    expect(rejected.audit).toMatchObject({ action: "reject", change: "rejected" });
    const reopened = decideDraft("owner", drafts, rejected.decisions, "pd2", { status: "pending" }, krIds);
    expect(reopened.audit).toMatchObject({ action: "update", change: "reopened" });
    const edit = { title: "  Позвонить в Studio Linha ", krId: "kr4", dueDate: "2026-12-09" };
    const edited = decideDraft("owner", drafts, {}, "pd1", { status: "pending", edit }, krIds);
    expect(edited.audit).toMatchObject({ action: "update", change: "edited" });
    expect(edited.decisions.pd1?.edit?.title).toBe("Позвонить в Studio Linha");
  });

  it("refuses an unknown draft or an edit without a title or with an unknown KR", () => {
    expect(() => decideDraft("owner", drafts, {}, "nope", { status: "approved" }, krIds)).toThrow();
    const bad = (title: string, krId: string) =>
      decideDraft(
        "owner",
        drafts,
        {},
        "pd1",
        { status: "pending", edit: { title, krId, dueDate: "2026-12-09" } },
        krIds,
      );
    expect(() => bad(" ", "kr1")).toThrow();
    expect(() => bad("ok", "kr99")).toThrow();
  });

  it("review check-ins return one journal entry per KR for the owner", () => {
    const audit = reviewCheckInAudit("owner", [...krIds]);
    expect(audit).toHaveLength(7);
    expect(audit[0]).toEqual({
      section: "goals",
      action: "create",
      entity: { type: "checkin", id: "kr1" },
      change: "checkedIn",
    });
  });
});

describe("Friday review numbers", () => {
  const values = orderKrWeekValues(orders, company.sprint.startDate, fridayReview.week, "2026-12-04");

  it("counts paid orders and the average ticket from orders at the week start and at the review", () => {
    expect(values.kr1).toEqual({ start: 2, end: 6 });
    expect(values.kr2).toEqual({ start: 97_000, end: 83_200 });
  });

  it("on the demo's today the same rule gives what Goals shows", () => {
    const today = orderKrWeekValues(orders, company.sprint.startDate, fridayReview.week, company.today);
    expect(today.kr1.end).toBe(paidOrdersInSprint().length);
    expect(today.kr2.end).toBe(averageTicketCents());
  });

  it("the stored KR week values end where Goals is today", () => {
    const current = new Map(objectives.flatMap((o) => o.keyResults).map((kr) => [kr.id, kr.current]));
    for (const [id, v] of Object.entries(fridayReview.krValues)) expect(v.end).toBe(current.get(id));
  });

  it("formats values and signed changes per unit", () => {
    expect(formatKrAmount("count", 7, yesNo)).toBe("7");
    expect(formatKrAmount("percent", 31, yesNo)).toBe("31%");
    expect(formatKrAmount("moneyCents", 83_200, yesNo)).toBe("R$ 832");
    expect(formatKrAmount("boolean", 0, yesNo)).toBe("нет");
    expect(formatKrChange("count", { start: 2, end: 6 })).toBe("+4");
    expect(formatKrChange("moneyCents", { start: 97_000, end: 83_200 })).toBe("−R$ 138");
    expect(formatKrChange("count", { start: 2, end: 2 })).toBe("0");
    expect(formatKrChange("boolean", { start: 0, end: 0 })).toBe("");
    expect(deltaTone({ start: 2, end: 6 })).toBe("up");
    expect(deltaTone({ start: 97_000, end: 83_200 })).toBe("down");
    expect(deltaTone({ start: 2, end: 2 })).toBe("flat");
  });

  it("run costs come from the AI usage rows: plan R$ 3,10 on Monday, review R$ 5,20 on Friday", () => {
    expect(plannerRunCostCents(aiUsageDays, plannerPlan.run.usageDate, "claude-reports")).toBe(310);
    expect(plannerRunCostCents(aiUsageDays, fridayReview.run.usageDate, "claude-reports")).toBe(520);
  });
});
