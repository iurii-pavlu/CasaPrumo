/**
 * What the owner may change in the role matrix (B-12c, Settings →
 * «Пользователи и права», docs/adr/0010-server-permissions.md).
 *
 * The owner can take a right away and give it back, but never give more than
 * docs/PLANNER_DEV.md §4 gives a role (`moduleAccess`, the defaults of
 * migration 0011). The row rules of B-11 (own jobs, own tasks, own posts,
 * Postgres RLS) and the owner-only figures (margin, partner terms, the
 * ledger) are fixed per role; a wider matrix would open a screen whose data
 * the database still refuses, or show money §4 keeps from the role. Two cells
 * never change: the owner's (every right) and Settings (the owner's).
 */
import type { Role } from "@/demo/types";
import { moduleAccess, type ModuleAccess, type RolePermissionRow, type ShellPage } from "./permissions";

export type MatrixAction = keyof ModuleAccess;

export const matrixActions: readonly MatrixAction[] = ["view", "edit", "export"];

/** May the owner switch this right on and off? Only rights §4 gives the role. */
export function canEditCell(role: Role, module: ShellPage, action: MatrixAction): boolean {
  if (role === "owner" || module === "settings") return false;
  return moduleAccess(role, module)[action];
}

/** Does the role have any right here that the owner may switch? */
export function isEditableModule(role: Role, module: ShellPage): boolean {
  return matrixActions.some((action) => canEditCell(role, module, action));
}

/**
 * The cell after the owner flips one right: view off takes edit and export
 * with it; edit or export on brings view (the table's check constraint).
 * Rights over the role's ceiling stay off.
 */
export function flipCell(
  role: Role,
  module: ShellPage,
  current: ModuleAccess,
  action: MatrixAction,
): ModuleAccess {
  const on = !current[action];
  const next: ModuleAccess =
    action === "view"
      ? on
        ? { ...current, view: true }
        : { view: false, edit: false, export: false }
      : { ...current, [action]: on, view: on ? true : current.view };
  return clampCell(role, module, next);
}

/**
 * A cell the server may store: within the role's ceiling, edit and export
 * only with view. The owner's cells and Settings stay as §4 has them.
 */
export function clampCell(role: Role, module: ShellPage, cell: ModuleAccess): ModuleAccess {
  const ceiling = moduleAccess(role, module);
  if (role === "owner" || module === "settings") return ceiling;
  const view = cell.view && ceiling.view;
  return {
    view,
    edit: view && cell.edit && ceiling.edit,
    export: view && cell.export && ceiling.export,
  };
}

/** The cell a stored row gives (a missing row is no access, as the server reads it). */
export function cellOf(rows: readonly RolePermissionRow[], role: Role, module: ShellPage): ModuleAccess {
  const row = rows.find((r) => r.role === role && r.module === module);
  return row ? { view: row.canView, edit: row.canEdit, export: row.canExport } : noAccess;
}

const noAccess: ModuleAccess = { view: false, edit: false, export: false };

export function sameCell(a: ModuleAccess, b: ModuleAccess): boolean {
  return a.view === b.view && a.edit === b.edit && a.export === b.export;
}

/** The cells the owner narrowed from the defaults, for the screen's «изменено» mark. */
export function isNarrowed(rows: readonly RolePermissionRow[], role: Role, module: ShellPage): boolean {
  return !sameCell(cellOf(rows, role, module), moduleAccess(role, module));
}
