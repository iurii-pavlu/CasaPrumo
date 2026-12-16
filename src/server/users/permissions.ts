/**
 * The owner's edits of the role matrix (B-12c, docs/adr/0010-server-permissions.md,
 * docs/PLANNER_DEV.md §4): Settings → «Пользователи и права», the
 * `role_permissions` table the gates read on every request.
 *
 * - Owner only, checked here whatever the caller checked.
 * - A right can be taken away and given back, never given beyond what §4
 *   gives the role (`canEditCell`, src/lib/permission-edits.ts): the row
 *   rules of B-11 and RLS are fixed per role. The owner's cells and Settings
 *   never change (the gates ignore them anyway).
 * - Each change and its journal entry (section settings) are one transaction;
 *   the next request of every person reads the new rows.
 */
import { and, eq } from "drizzle-orm";
import { rolePermissions } from "@/db/schema";
import type { Role } from "@/demo/types";
import { clampCell, sameCell } from "@/lib/permission-edits";
import {
  isRole,
  moduleAccess,
  rolePermissionRows,
  shellPages,
  type ModuleAccess,
  type RolePermissionRow,
  type ShellPage,
} from "@/lib/permissions";
import { withAudit, type AuditContext, type DbExecutor } from "../audit";
import { roleNameRu, UsersError, type UsersActor } from "./index";

const moduleNameRu: Record<ShellPage, string> = {
  goals: "Цели и задачи",
  orders: "Заказы и клиенты",
  jobs: "Монтажи",
  finance: "Финансы",
  team: "Команда",
  marketing: "Маркетинг",
  metrics: "Метрики",
  social: "Соцсети",
  partners: "Партнёры",
  mailing: "Рассылки",
  reports: "Отчёты и журнал",
  "partner-panel": "Панель подрядчика",
  settings: "Настройки",
};

function assertOwner(actor: UsersActor): void {
  if (actor.role !== "owner") throw new UsersError("FORBIDDEN");
}

function rightsRu(cell: ModuleAccess): string {
  const said = [cell.view && "просмотр", cell.edit && "изменение", cell.export && "выгрузка"].filter(Boolean);
  return said.length > 0 ? said.join(", ") : "нет доступа";
}

const toCell = (cell: ModuleAccess): ModuleAccess => ({
  view: cell.view === true,
  edit: cell.edit === true,
  export: cell.export === true,
});

const rowCell = (row: RolePermissionRow | undefined): ModuleAccess =>
  row
    ? { view: row.canView, edit: row.canEdit, export: row.canExport }
    : { view: false, edit: false, export: false };

async function readRows(db: DbExecutor): Promise<RolePermissionRow[]> {
  return db
    .select({
      role: rolePermissions.role,
      module: rolePermissions.module,
      canView: rolePermissions.canView,
      canEdit: rolePermissions.canEdit,
      canExport: rolePermissions.canExport,
    })
    .from(rolePermissions);
}

/** The matrix as stored, for the owner's screen. */
export async function listPermissions(db: DbExecutor, actor: UsersActor): Promise<RolePermissionRow[]> {
  assertOwner(actor);
  return readRows(db);
}

export interface PermissionChange {
  role: Role;
  module: ShellPage;
  /** The cell as the owner's screen showed it: a cell changed since (another tab) is `CONFLICT`. */
  from: ModuleAccess;
  cell: ModuleAccess;
}

/**
 * Stores one cell. Refuses the owner's cells, Settings, an unknown role or
 * module (`INVALID`) and any right over the role's ceiling (`NOT_ALLOWED`),
 * rather than storing less than was asked. The same cell again writes nothing.
 * A cell that is no longer what the screen showed (`from`, changed in another
 * tab or by «Вернуть по умолчанию») is `CONFLICT`: the screen reloads the
 * rows instead of silently giving back a right taken away meanwhile.
 */
export async function setPermission(
  db: DbExecutor,
  context: AuditContext,
  actor: UsersActor,
  change: PermissionChange,
): Promise<{ changed: boolean }> {
  assertOwner(actor);
  const { role, module, cell, from } = change;
  if (!isRole(role) || !shellPages.includes(module)) throw new UsersError("INVALID", "cell");
  if (role === "owner" || module === "settings") throw new UsersError("NOT_ALLOWED");
  const wanted = toCell(cell);
  if (!sameCell(clampCell(role, module, wanted), wanted)) throw new UsersError("NOT_ALLOWED");
  const where = and(eq(rolePermissions.role, role), eq(rolePermissions.module, module));
  const [current] = await db
    .select({
      canView: rolePermissions.canView,
      canEdit: rolePermissions.canEdit,
      canExport: rolePermissions.canExport,
    })
    .from(rolePermissions)
    .where(where);
  if (sameCell(rowCell(current && { role, module, ...current }), wanted)) return { changed: false };
  return withAudit(db, context, async (tx, audit) => {
    const [locked] = await tx
      .select({
        canView: rolePermissions.canView,
        canEdit: rolePermissions.canEdit,
        canExport: rolePermissions.canExport,
      })
      .from(rolePermissions)
      .where(where)
      .for("update");
    const before = rowCell(locked && { role, module, ...locked });
    if (!sameCell(before, toCell(from))) throw new UsersError("CONFLICT");
    await tx
      .insert(rolePermissions)
      .values({ role, module, canView: wanted.view, canEdit: wanted.edit, canExport: wanted.export })
      .onConflictDoUpdate({
        target: [rolePermissions.role, rolePermissions.module],
        set: { canView: wanted.view, canEdit: wanted.edit, canExport: wanted.export },
      });
    audit.record({
      section: "settings",
      action: "permissions_changed",
      entityType: "role_permission",
      entityId: `${role}:${module}`,
      summaryRu: `Права изменены: ${roleNameRu[role]} · ${moduleNameRu[module]}: ${rightsRu(before)} → ${rightsRu(wanted)}`,
      diff: { before, after: wanted },
    });
    return { changed: true };
  });
}

/**
 * Puts every cell back to §4's defaults (`rolePermissionRows`, the rows of
 * migration 0011), one journal entry listing what changed. Nothing to
 * restore: nothing written.
 */
export async function restoreDefaultPermissions(
  db: DbExecutor,
  context: AuditContext,
  actor: UsersActor,
): Promise<{ restored: number }> {
  assertOwner(actor);
  const differs = (stored: readonly RolePermissionRow[]) =>
    rolePermissionRows().filter(
      (d) =>
        !sameCell(
          rowCell(stored.find((r) => r.role === d.role && r.module === d.module)),
          moduleAccess(d.role, d.module),
        ),
    );
  if (differs(await readRows(db)).length === 0) return { restored: 0 };
  return withAudit(db, context, async (tx, audit) => {
    // Every row locked, so a cell changed meanwhile is either restored here or waits.
    const stored = await tx
      .select({
        role: rolePermissions.role,
        module: rolePermissions.module,
        canView: rolePermissions.canView,
        canEdit: rolePermissions.canEdit,
        canExport: rolePermissions.canExport,
      })
      .from(rolePermissions)
      .for("update");
    const changes = differs(stored);
    for (const d of changes) {
      await tx
        .insert(rolePermissions)
        .values(d)
        .onConflictDoUpdate({
          target: [rolePermissions.role, rolePermissions.module],
          set: { canView: d.canView, canEdit: d.canEdit, canExport: d.canExport },
        });
    }
    audit.record({
      section: "settings",
      action: "permissions_restored",
      entityType: "role_permission",
      entityId: "all",
      summaryRu: `Права возвращены по умолчанию; изменено ячеек: ${changes.length}: ${changes
        .map((d) => `${roleNameRu[d.role]} · ${moduleNameRu[d.module]}`)
        .join(", ")}`,
      diff: {
        before: changes.map((d) => ({
          cell: `${d.role}:${d.module}`,
          ...rowCell(stored.find((r) => r.role === d.role && r.module === d.module)),
        })),
        after: changes.map((d) => ({ cell: `${d.role}:${d.module}`, ...moduleAccess(d.role, d.module) })),
      },
    });
    return { restored: changes.length };
  });
}
