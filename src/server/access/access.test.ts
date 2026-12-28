import { describe, expect, it } from "vitest";
import { rolePermissionRows, roles, shellPages } from "@/lib/permissions";
import { decidePage, homeOf } from "./decide";
import { allows, editsOf, matrixFromRows, pagesOf } from "./matrix";

const defaults = matrixFromRows(rolePermissionRows());
const none = matrixFromRows([]);

describe("server role matrix (B-10)", () => {
  it("gives every role exactly the cells of the default matrix", () => {
    for (const row of rolePermissionRows()) {
      expect(allows(defaults, row.role, row.module, "view")).toBe(row.canView);
      expect(allows(defaults, row.role, row.module, "edit")).toBe(row.canEdit || row.role === "owner");
      expect(allows(defaults, row.role, row.module, "export")).toBe(row.canExport || row.role === "owner");
    }
  });

  it("manager: orders, schedule and messaging but no payroll, P&L or settings (PLANNER_DEV §4, A-28b)", () => {
    expect(allows(defaults, "manager", "orders", "edit")).toBe(true);
    expect(allows(defaults, "manager", "jobs", "edit")).toBe(true);
    expect(allows(defaults, "manager", "mailing", "edit")).toBe(true);
    expect(allows(defaults, "manager", "marketing", "view")).toBe(true);
    expect(allows(defaults, "manager", "marketing", "edit")).toBe(true);
    for (const page of ["finance", "team", "reports", "settings"] as const)
      expect(allows(defaults, "manager", page, "view")).toBe(false);
  });

  it("fails closed without rows, except for the owner, and keeps Settings the owner's", () => {
    for (const role of roles)
      for (const page of shellPages) expect(allows(none, role, page, "view")).toBe(role === "owner");
    const widened = matrixFromRows([
      { role: "manager", module: "settings", canView: true, canEdit: true, canExport: false },
      { role: "manager", module: "finance", canView: false, canEdit: true, canExport: true },
    ]);
    expect(allows(widened, "manager", "settings", "view")).toBe(false);
    // Edit or export without view is no access (the table's own check refuses such a row too).
    expect(allows(widened, "manager", "finance", "edit")).toBe(false);
  });

  it("never gives a role more than the §4 defaults, whatever the rows say (B-12c review)", () => {
    // Rows widened by hand in the database: the gate keeps to the ceiling the owner's edits keep to.
    const widened = matrixFromRows(
      roles.flatMap((role) =>
        shellPages.map((module) => ({ role, module, canView: true, canEdit: true, canExport: true })),
      ),
    );
    for (const row of rolePermissionRows())
      for (const action of ["view", "edit", "export"] as const)
        expect(allows(widened, row.role, row.module, action)).toBe(
          row.role === "owner" || allows(defaults, row.role, row.module, action),
        );
    expect(allows(widened, "manager", "finance", "view")).toBe(false);
    expect(allows(widened, "accountant", "finance", "edit")).toBe(false);
    expect(allows(widened, "installer", "orders", "view")).toBe(false);
  });
});

describe("page gate (B-10)", () => {
  it("sends a signed-out visitor to the login screen, whatever the page", () => {
    expect(decidePage({ module: "goals" }, null, defaults)).toEqual({ kind: "login" });
    expect(decidePage({ signedIn: true }, null, defaults)).toEqual({ kind: "login" });
    expect(decidePage({ installerApp: true }, null, defaults)).toEqual({ kind: "login" });
  });

  it("lets a role in only where the matrix says, else sends it home", () => {
    expect(decidePage({ module: "orders" }, "manager", defaults)).toEqual({ kind: "allow" });
    expect(decidePage({ module: "finance" }, "manager", defaults)).toEqual({
      kind: "redirect",
      to: "/home",
    });
    expect(decidePage({ module: "orders" }, "installer", defaults)).toEqual({ kind: "redirect", to: "/m" });
    expect(decidePage({ module: "orders" }, "accountant", defaults)).toEqual({
      kind: "redirect",
      to: "/finance",
    });
    expect(decidePage({ module: "finance" }, "accountant", defaults)).toEqual({ kind: "allow" });
    expect(decidePage({ module: "finance", action: "edit" }, "accountant", defaults).kind).toBe("redirect");
    expect(decidePage({ module: "goals", ownerOnly: true }, "manager", defaults)).toEqual({
      kind: "redirect",
      to: "/home",
    });
    expect(decidePage({ module: "goals", ownerOnly: true }, "owner", defaults)).toEqual({ kind: "allow" });
  });

  it("opens Home to the owner and to a manager with a module left (H-01)", () => {
    expect(decidePage({ home: true }, "owner", none)).toEqual({ kind: "allow" });
    expect(decidePage({ home: true }, "manager", defaults)).toEqual({ kind: "allow" });
    expect(decidePage({ home: true }, "manager", none)).toEqual({ kind: "notFound" });
    expect(decidePage({ home: true }, "accountant", defaults)).toEqual({ kind: "redirect", to: "/finance" });
    expect(decidePage({ home: true }, "contractor", defaults)).toEqual({
      kind: "redirect",
      to: "/partner-panel",
    });
    expect(decidePage({ home: true }, "installer", defaults)).toEqual({ kind: "redirect", to: "/m" });
    expect(decidePage({ home: true }, null, defaults)).toEqual({ kind: "login" });
  });

  it("opens the phone app to installers and the owner only", () => {
    expect(decidePage({ installerApp: true }, "installer", defaults)).toEqual({ kind: "allow" });
    expect(decidePage({ installerApp: true }, "owner", defaults)).toEqual({ kind: "allow" });
    expect(decidePage({ installerApp: true }, "contractor", defaults)).toEqual({
      kind: "redirect",
      to: "/partner-panel",
    });
  });

  it("lands each role on its home (homeFor)", () => {
    expect(homeOf(defaults, "owner")).toBe("/home");
    expect(homeOf(defaults, "manager")).toBe("/home");
    expect(homeOf(defaults, "contractor")).toBe("/partner-panel");
    expect(homeOf(defaults, "accountant")).toBe("/finance");
    expect(homeOf(defaults, "installer")).toBe("/m");
  });

  it("never loops: no home, or already home, is a 404", () => {
    expect(homeOf(none, "manager")).toBeNull();
    expect(decidePage({ module: "orders" }, "manager", none)).toEqual({ kind: "notFound" });
    expect(decidePage({ module: "finance" }, "manager", defaults, "/home")).toEqual({ kind: "notFound" });
  });
});

describe("page gate and contractor work (B-11)", () => {
  it("opens Social to a content contractor only", () => {
    expect(decidePage({ module: "social" }, "contractor", defaults, "/social", ["content"])).toEqual({
      kind: "allow",
    });
    expect(decidePage({ module: "social" }, "contractor", defaults, "/social", ["ads"])).toEqual({
      kind: "redirect",
      to: "/partner-panel",
    });
    expect(decidePage({ module: "social" }, "contractor", defaults, "/social")).toEqual({
      kind: "redirect",
      to: "/partner-panel",
    });
    expect(decidePage({ module: "social" }, "manager", defaults, "/social")).toEqual({ kind: "allow" });
  });
});

describe("route gate helpers (B-10)", () => {
  it("refuses only requests another site started", async () => {
    const { isCrossSite } = await import("./http");
    const at = (site?: string) => ({ headers: new Headers(site ? { "sec-fetch-site": site } : {}) });
    expect(isCrossSite(at())).toBe(false);
    expect(isCrossSite(at("same-origin"))).toBe(false);
    expect(isCrossSite(at("none"))).toBe(false);
    expect(isCrossSite(at("cross-site"))).toBe(true);
    expect(isCrossSite(at("same-site"))).toBe(true);
  });
});

describe("a person's pages from the stored matrix (B-12c)", () => {
  const defaults = matrixFromRows(rolePermissionRows());

  it("are the role's viewable modules; Social for a content contractor only", () => {
    expect(pagesOf(defaults, "contractor", ["content"])).toEqual(["goals", "social", "partner-panel"]);
    expect(pagesOf(defaults, "contractor", ["ads"])).toEqual(["goals", "partner-panel"]);
    expect(pagesOf(defaults, "owner", [])).toEqual([...shellPages]);
  });

  it("lose a module the owner took away", () => {
    const narrowed = matrixFromRows(
      rolePermissionRows().map((r) =>
        r.role === "manager" && r.module === "mailing" ? { ...r, canView: false, canEdit: false } : r,
      ),
    );
    expect(pagesOf(narrowed, "manager", [])).not.toContain("mailing");
    expect(pagesOf(narrowed, "manager", [])).toContain("orders");
  });

  it("edits: the modules the person may change; a module narrowed to view only stays a page but not an edit", () => {
    const managerPages = pagesOf(defaults, "manager", []);
    expect(editsOf(defaults, "manager", managerPages).sort()).toEqual(
      ["goals", "jobs", "mailing", "marketing", "orders", "partners"].sort(),
    );
    const viewOnly = matrixFromRows(
      rolePermissionRows().map((r) =>
        r.role === "manager" && r.module === "orders" ? { ...r, canEdit: false } : r,
      ),
    );
    const pages = pagesOf(viewOnly, "manager", []);
    expect(pages).toContain("orders");
    expect(editsOf(viewOnly, "manager", pages)).not.toContain("orders");
    expect(editsOf(viewOnly, "manager", pages)).toContain("jobs");
    // A page the person cannot open is never an edit, whatever the row says.
    expect(editsOf(defaults, "manager", ["finance"])).toEqual([]);
    expect(editsOf(defaults, "accountant", pagesOf(defaults, "accountant", []))).toEqual([]);
  });
});
