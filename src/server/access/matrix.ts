/**
 * The role matrix as the server enforces it (B-10, docs/BACKEND.md §7,
 * docs/PLANNER_DEV.md §4): `role_permissions` rows (role × module ×
 * view/edit/export) read from the database on every request, so a change
 * the owner makes in Settings applies at once (B-12).
 *
 * Two rules sit above the rows and cannot be changed from the matrix:
 * - the owner may do everything, so no edit of the rows can lock the owner out;
 * - Settings (keys, users, the server) stays the owner's (BACKEND §16).
 * Rules finer than a module (own rows, margin, partner terms, the journal)
 * stay in the services and the repositories (`src/lib/permissions.ts`, B-11).
 * A missing row means no access: the matrix fails closed.
 */
import { rolePermissions } from "@/db/schema";
import type { ContractorWork, Role } from "@/demo/types";
import {
  moduleAccess,
  shellPages,
  type ModuleAccess,
  type RolePermissionRow,
  type ShellPage,
} from "@/lib/permissions";
import type { DbExecutor } from "../audit/types";

export type Action = keyof ModuleAccess;

/** One cell per `role:module`; built only by `matrixFromRows`. */
export type PermissionMatrix = ReadonlyMap<string, ModuleAccess>;

/** Modules no row can open to anyone but the owner. */
const OWNER_ONLY_MODULES: ReadonlySet<ShellPage> = new Set(["settings"]);

const key = (role: Role, module: ShellPage) => `${role}:${module}`;

export function matrixFromRows(rows: readonly RolePermissionRow[]): PermissionMatrix {
  return new Map(
    rows.map((r) => [key(r.role, r.module), { view: r.canView, edit: r.canEdit, export: r.canExport }]),
  );
}

/**
 * May `role` do `action` in `module`? Edit and export need view too, as the
 * table's check constraint says. A row never gives more than PLANNER_DEV §4
 * gives the role (`moduleAccess`, the ceiling the owner's matrix edits keep
 * to, B-12c): a row widened in the database by hand or by a bug still opens
 * nothing the row rules of B-11 were not built for.
 */
export function allows(matrix: PermissionMatrix, role: Role, module: ShellPage, action: Action): boolean {
  if (role === "owner") return true;
  if (OWNER_ONLY_MODULES.has(module)) return false;
  const cell = matrix.get(key(role, module));
  const ceiling = moduleAccess(role, module);
  if (!cell?.view || !ceiling.view) return false;
  return cell[action] && ceiling[action];
}

/** The modules `role` may open, in dock order (the owner's matrix order). */
export function viewableModules(matrix: PermissionMatrix, role: Role): ShellPage[] {
  return shellPages.filter((module) => allows(matrix, role, module, "view"));
}

/**
 * The modules one person may open: the role's viewable modules, and Social
 * for a contractor only with content work (own posts, A-34b, B-11). The dock
 * and the page gate agree on this.
 */
export function pagesOf(matrix: PermissionMatrix, role: Role, work: readonly ContractorWork[]): ShellPage[] {
  return viewableModules(matrix, role).filter(
    (module) => !(module === "social" && role === "contractor" && !work.includes("content")),
  );
}

/** The modules `role` may change under the stored matrix (a page it cannot open is never one). */
export function editsOf(matrix: PermissionMatrix, role: Role, pages: readonly ShellPage[]): ShellPage[] {
  return pages.filter((module) => allows(matrix, role, module, "edit"));
}

/** Reads `role_permissions`. Called per request: the table has 65 rows at most. */
export async function loadPermissionMatrix(db: DbExecutor): Promise<PermissionMatrix> {
  const rows = await db
    .select({
      role: rolePermissions.role,
      module: rolePermissions.module,
      canView: rolePermissions.canView,
      canEdit: rolePermissions.canEdit,
      canExport: rolePermissions.canExport,
    })
    .from(rolePermissions);
  return matrixFromRows(rows);
}
