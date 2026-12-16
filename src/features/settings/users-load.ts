import type { SignedInViewer } from "@/server/access";
import { authDeps } from "@/server/auth";
import { listUsers, type UserRow } from "@/server/users";

/**
 * People for Settings → «Пользователи и права» (B-12): the real `users` rows
 * for the signed-in owner, or null in the demo (the screen keeps its invented
 * list). Call after the page's `guardPage`.
 */
export async function loadUsers(viewer: SignedInViewer | null): Promise<UserRow[] | null> {
  const deps = await authDeps();
  if (!deps || !viewer) return null;
  return listUsers(deps.db, { id: viewer.personId, role: viewer.role });
}
