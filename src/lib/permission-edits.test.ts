import { describe, expect, it } from "vitest";
import { canEditCell, cellOf, clampCell, flipCell, isEditableModule, isNarrowed } from "./permission-edits";
import { moduleAccess, roles, rolePermissionRows, shellPages } from "./permissions";

const none = { view: false, edit: false, export: false };

describe("what the owner may change in the matrix (B-12c)", () => {
  it("never the owner's cells or Settings", () => {
    for (const page of shellPages)
      for (const a of ["view", "edit", "export"] as const) expect(canEditCell("owner", page, a)).toBe(false);
    for (const role of roles) expect(isEditableModule(role, "settings")).toBe(false);
  });

  it("only the rights PLANNER_DEV §4 gives the role", () => {
    for (const role of roles)
      for (const page of shellPages) {
        if (role === "owner" || page === "settings") continue;
        const ceiling = moduleAccess(role, page);
        expect(canEditCell(role, page, "view")).toBe(ceiling.view);
        expect(canEditCell(role, page, "edit")).toBe(ceiling.edit);
        expect(canEditCell(role, page, "export")).toBe(ceiling.export);
      }
    // The accountant reads Finance and exports it, never changes it; the manager never sees Finance.
    expect(canEditCell("accountant", "finance", "edit")).toBe(false);
    expect(canEditCell("accountant", "finance", "export")).toBe(true);
    expect(isEditableModule("manager", "finance")).toBe(false);
    expect(isEditableModule("installer", "jobs")).toBe(false);
  });

  it("view off takes edit and export with it; edit or export on brings view back", () => {
    const full = moduleAccess("accountant", "finance");
    expect(flipCell("accountant", "finance", full, "view")).toEqual(none);
    expect(flipCell("accountant", "finance", none, "export")).toEqual({
      view: true,
      edit: false,
      export: true,
    });
    expect(flipCell("accountant", "finance", { view: true, edit: false, export: true }, "export")).toEqual({
      view: true,
      edit: false,
      export: false,
    });
    expect(flipCell("manager", "orders", none, "edit")).toEqual({ view: true, edit: true, export: false });
  });

  it("a right over the ceiling stays off", () => {
    expect(flipCell("accountant", "finance", { view: true, edit: false, export: false }, "edit")).toEqual({
      view: true,
      edit: false,
      export: false,
    });
    expect(clampCell("manager", "finance", { view: true, edit: true, export: true })).toEqual(none);
    expect(clampCell("owner", "goals", none)).toEqual(moduleAccess("owner", "goals"));
  });

  it("reads stored rows; a missing row is no access; narrowed cells are marked", () => {
    const rows = rolePermissionRows();
    expect(cellOf(rows, "manager", "orders")).toEqual(moduleAccess("manager", "orders"));
    expect(cellOf([], "manager", "orders")).toEqual(none);
    expect(isNarrowed(rows, "manager", "orders")).toBe(false);
    const narrowed = rows.map((r) =>
      r.role === "manager" && r.module === "orders" ? { ...r, canEdit: false } : r,
    );
    expect(isNarrowed(narrowed, "manager", "orders")).toBe(true);
  });
});
