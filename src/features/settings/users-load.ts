import type { RolePermissionRow } from "@/lib/permissions";
import type { SignedInViewer } from "@/server/access";
import { authDeps } from "@/server/auth";
import { listStaffDevices, listUsers, type StaffDeviceRow, type UserRow } from "@/server/users";
import { listPermissions } from "@/server/users/permissions";

/**
 * People, staff devices and the stored role matrix for Settings →
 * «Пользователи и права» (B-12): the real rows for the signed-in owner, or
 * null in the demo (the screen keeps its invented lists and §4's matrix).
 * Call after the page's `guardPage`.
 */
export async function loadUsers(
  viewer: SignedInViewer | null,
): Promise<{ users: UserRow[]; devices: StaffDeviceRow[]; permissions: RolePermissionRow[] } | null> {
  const deps = await authDeps();
  if (!deps || !viewer) return null;
  const actor = { id: viewer.personId, role: viewer.role };
  const [users, devices, permissions] = await Promise.all([
    listUsers(deps.db, actor),
    listStaffDevices(deps.db, actor),
    listPermissions(deps.db, actor),
  ]);
  return { users, devices, permissions };
}
