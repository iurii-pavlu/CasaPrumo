import { describe, expect, it } from "vitest";
import {
  canAccess,
  canBuildReports,
  canEditFinance,
  canEditPartnerTerms,
  canSeeAiUsage,
  canEditSettings,
  canExportFinance,
  canSeeCash,
  canSeeJournal,
  canSeeMargin,
  homeFor,
  roles,
  visiblePages,
} from "./permissions";

describe("role matrix (docs/03_screens.md §8)", () => {
  it("gives the owner every section and Settings", () => {
    expect(visiblePages("owner")).toHaveLength(12);
    expect(canAccess("owner", "settings")).toBe(true);
  });

  it("keeps the manager out of Finance, Team, Reports and Settings", () => {
    for (const page of ["finance", "team", "reports", "settings"] as const) {
      expect(canAccess("manager", page), page).toBe(false);
    }
    expect(canAccess("manager", "orders")).toBe(true);
    expect(canSeeCash("manager")).toBe(false);
    expect(canSeeMargin("manager")).toBe(false);
    expect(canSeeMargin("owner")).toBe(true);
  });

  it("limits the accountant to Finance and Reports", () => {
    expect(visiblePages("accountant")).toEqual(["finance", "reports"]);
    expect(homeFor("accountant")).toBe("/finance");
    expect(canEditFinance("accountant")).toBe(false);
    expect(canSeeCash("accountant")).toBe(true);
  });

  it("lets owner and accountant build reports; AI usage is owner-only", () => {
    for (const role of roles) {
      expect(canBuildReports(role), role).toBe(role === "owner" || role === "accountant");
      expect(canSeeAiUsage(role), role).toBe(role === "owner");
    }
  });

  it("shows the journal and backups to the owner only; the accountant opens Reports for exports", () => {
    for (const role of roles) expect(canSeeJournal(role), role).toBe(role === "owner");
    expect(canAccess("accountant", "reports")).toBe(true);
  });

  it("gives the contractor no client or finance sections", () => {
    for (const page of ["orders", "finance", "jobs", "reports"] as const) {
      expect(canAccess("contractor", page), page).toBe(false);
    }
  });

  it("sends the installer to the phone app", () => {
    expect(visiblePages("installer")).toEqual([]);
    expect(homeFor("installer")).toBe("/m");
  });

  it("lets only the owner write to Finance", () => {
    expect(roles.filter((r) => canEditFinance(r))).toEqual(["owner"]);
  });

  it("lets the owner and the accountant export Finance, nobody else", () => {
    expect(roles.filter((r) => canExportFinance(r))).toEqual(["owner", "accountant"]);
  });

  it("lets only the owner see and change Settings", () => {
    expect(roles.filter((r) => canAccess(r, "settings"))).toEqual(["owner"]);
    expect(roles.filter((r) => canEditSettings(r))).toEqual(["owner"]);
  });

  it("opens Partners to the owner and the manager; only the owner sets partner terms", () => {
    expect(roles.filter((r) => canAccess(r, "partners"))).toEqual(["owner", "manager"]);
    expect(roles.filter((r) => canEditPartnerTerms(r))).toEqual(["owner"]);
  });
});
