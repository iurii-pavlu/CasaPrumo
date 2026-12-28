import { describe, expect, it } from "vitest";
import {
  accessScope,
  canAccess,
  canManageClientData,
  canOpenPage,
  canManageUsers,
  canApprovePlannerDrafts,
  canDownloadPortfolio,
  canSeeFridayReview,
  moduleAccess,
  pagesFor,
  requiresTwoFactor,
  rolePermissionRows,
  shellPages,
  canBuildReports,
  canEditFinance,
  canEditPartnerTerms,
  canSeeAiUsage,
  canEditSettings,
  canExportFinance,
  canSeeCash,
  canSeeContractorPanel,
  canSeeJournal,
  canSeeMargin,
  homeFor,
  roles,
  visiblePages,
} from "./permissions";

describe("role matrix (docs/03_screens.md §8)", () => {
  it("gives the owner every section, the contractor panel preview and Settings", () => {
    expect(visiblePages("owner")).toHaveLength(13);
    expect(canAccess("owner", "partner-panel")).toBe(true);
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

  it("lands the owner and a manager on Home, which is not a module (H-01)", () => {
    for (const role of ["owner", "manager"] as const) {
      expect(homeFor(role), role).toBe("/home");
      expect(visiblePages(role), role).not.toContain("home");
    }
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

  it("lets only the owner take a client's photo out of the panel (C-03)", () => {
    for (const role of roles) expect(canDownloadPortfolio(role), role).toBe(role === "owner");
  });

  it("gives the contractor no client, finance or company-wide marketing sections", () => {
    for (const page of ["orders", "finance", "jobs", "team", "marketing", "metrics", "reports"] as const) {
      expect(canAccess("contractor", page), page).toBe(false);
    }
    expect(visiblePages("contractor")).toEqual(["partner-panel", "social", "goals"]);
    expect(homeFor("contractor")).toBe("/partner-panel");
    expect(canSeeCash("contractor")).toBe(false);
  });

  it("opens Social to a content contractor only (A-34b)", () => {
    expect(pagesFor("contractor", ["ads"])).toEqual(["partner-panel", "goals"]);
    expect(pagesFor("contractor", ["content"])).toEqual(["partner-panel", "social", "goals"]);
    expect(pagesFor("contractor")).toEqual(["partner-panel", "goals"]);
    expect(canOpenPage("contractor", "social", ["ads"])).toBe(false);
    expect(canOpenPage("contractor", "social", ["content"])).toBe(true);
    expect(canOpenPage("contractor", "marketing", ["ads", "content"])).toBe(false);
    for (const role of ["owner", "manager"] as const) expect(canOpenPage(role, "social"), role).toBe(true);
    for (const role of ["installer", "accountant"] as const)
      expect(canOpenPage(role, "social", ["content"]), role).toBe(false);
  });

  it("opens a contractor panel to that contractor and to the owner only", () => {
    expect(canSeeContractorPanel("contractor", "contractor-ads", "contractor-ads")).toBe(true);
    expect(canSeeContractorPanel("contractor", "contractor-ads", "contractor-content")).toBe(false);
    expect(canSeeContractorPanel("owner", "owner", "contractor-ads")).toBe(true);
    for (const role of ["manager", "installer", "accountant"] as const) {
      expect(canSeeContractorPanel(role, "contractor-ads", "contractor-ads"), role).toBe(false);
      expect(canAccess(role, "partner-panel"), role).toBe(false);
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

describe("permission matrix role × module × view/edit/export (Settings → Пользователи и права)", () => {
  it("has one row per role and module, like `role_permissions`", () => {
    const rows = rolePermissionRows();
    expect(shellPages).toHaveLength(13);
    expect(rows).toHaveLength(roles.length * shellPages.length);
    expect(new Set(rows.map((r) => `${r.role}:${r.module}`)).size).toBe(rows.length);
  });

  it("shows exactly what the screens let each role see, and nothing without view", () => {
    for (const row of rolePermissionRows()) {
      const key = `${row.role}:${row.module}`;
      expect(row.canView, key).toBe(canAccess(row.role, row.module));
      if (!row.canView) expect(row.canEdit || row.canExport, key).toBe(false);
    }
  });

  it("uses the same rules as Finance, Settings, Reports and client data", () => {
    for (const role of roles) {
      expect(moduleAccess(role, "finance").edit, role).toBe(
        canAccess(role, "finance") && canEditFinance(role),
      );
      expect(moduleAccess(role, "finance").export, role).toBe(
        canAccess(role, "finance") && canExportFinance(role),
      );
      expect(moduleAccess(role, "settings").edit, role).toBe(
        canAccess(role, "settings") && canEditSettings(role),
      );
      expect(moduleAccess(role, "reports").export, role).toBe(canBuildReports(role));
      expect(moduleAccess(role, "orders").export, role).toBe(
        canAccess(role, "orders") && canManageClientData(role),
      );
    }
  });

  it("gives the owner everything to see and change; the contractor panel is a read-only view", () => {
    for (const page of shellPages) {
      expect(moduleAccess("owner", page).view, page).toBe(true);
      expect(moduleAccess("owner", page).edit, page).toBe(page !== "partner-panel");
      expect(accessScope("owner", page), page).toBeNull();
    }
    expect(moduleAccess("owner", "partner-panel")).toEqual({ view: true, edit: false, export: true });
  });

  it("keeps the accountant to reading and exporting Finance and Reports", () => {
    expect(moduleAccess("accountant", "finance")).toEqual({ view: true, edit: false, export: true });
    expect(moduleAccess("accountant", "reports")).toEqual({ view: true, edit: false, export: true });
    expect(accessScope("accountant", "finance")).toBe("readExport");
    expect(accessScope("accountant", "reports")).toBe("exportsOnly");
  });

  it("lets the manager change orders, schedule, campaigns, partners and messaging only (PLANNER_DEV §4, C-01)", () => {
    expect(moduleAccess("manager", "orders")).toEqual({ view: true, edit: true, export: false });
    expect(accessScope("manager", "orders")).toBe("noMargin");
    expect(moduleAccess("manager", "metrics")).toEqual({ view: true, edit: false, export: false });
    for (const page of ["jobs", "marketing", "partners", "mailing"] as const)
      expect(moduleAccess("manager", page), page).toEqual({ view: true, edit: true, export: false });
    expect(accessScope("manager", "partners")).toBe("noTerms");
    expect(accessScope("manager", "goals")).toBe("ownTasks");
    expect(moduleAccess("manager", "social")).toEqual({ view: true, edit: false, export: false });
  });

  it("gives the installer nothing in the owner shell and the contractor own tasks, campaigns and posts only", () => {
    for (const page of shellPages) expect(moduleAccess("installer", page).view, page).toBe(false);
    expect(moduleAccess("contractor", "goals")).toEqual({ view: true, edit: true, export: false });
    expect(accessScope("contractor", "goals")).toBe("ownTasks");
    expect(moduleAccess("contractor", "partner-panel")).toEqual({ view: true, edit: false, export: true });
    expect(accessScope("contractor", "partner-panel")).toBe("ownCampaigns");
    expect(moduleAccess("contractor", "social")).toEqual({ view: true, edit: false, export: false });
    expect(accessScope("contractor", "social")).toBe("ownPosts");
    for (const page of shellPages.filter((p) => !["goals", "partner-panel", "social"].includes(p)))
      expect(moduleAccess("contractor", page), page).toEqual({ view: false, edit: false, export: false });
  });

  it("lets only the owner manage users; 2FA is required for every role", () => {
    expect(roles.filter((r) => canManageUsers(r))).toEqual(["owner"]);
    expect(roles.filter((r) => requiresTwoFactor(r))).toEqual([...roles]);
  });

  it("lets only the owner decide Planner drafts and see the Friday review (BACKEND §1 rule 8)", () => {
    for (const role of roles) {
      expect(canApprovePlannerDrafts(role), role).toBe(role === "owner");
      expect(canSeeFridayReview(role), role).toBe(role === "owner");
    }
  });
});
