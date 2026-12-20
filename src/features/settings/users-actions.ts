"use server";

/**
 * Server actions of Settings → «Пользователи и права» (B-12). Only the owner
 * reaches them (Settings is the owner's, ADR 0010) and the users service
 * checks the owner role again. With the real sign-in each change and its
 * journal entry are one transaction; in the demo they answer "demo" and the
 * screen keeps the Phase A behaviour on the device. What comes back: a
 * status, the owner's list of people and staff devices and, for an
 * invitation, its link once. B-12b: the owner's «Сбросить 2FA» and signing a
 * staff member out on one or every device. B-12c: a staff member's role,
 * position and contractor work; the role matrix (one cell, or back to the
 * defaults), which answers with the stored rows.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor, type SignedInViewer } from "@/server/access";
import { auditContextFromRequest } from "@/server/audit";
import { authDeps, errorLabel, type AuthDeps } from "@/server/auth";
import { listPermissions, restoreDefaultPermissions, setPermission } from "@/server/users/permissions";
import type { RolePermissionRow, ShellPage } from "@/lib/permissions";
import type { Role } from "@/demo/types";
import {
  changeUserRole,
  deactivateUser,
  endAllStaffSessions,
  endStaffSession,
  inviteUser,
  listStaffDevices,
  listUsers,
  reactivateUser,
  renewInvitation,
  resetStaffTwoFactor,
  UsersError,
  type StaffDeviceRow,
  type UserRow,
  type UsersActor,
} from "@/server/users";
import {
  parseInvite,
  parseRoleDraft,
  type InviteDraft,
  type InviteErrors,
  type RoleDraft,
  type RoleErrors,
} from "./users-logic";

type Refusal = { status: "demo" | "signed_out" | "forbidden" | "not_allowed" | "error" };

/** The owner's screen after a change: people and staff devices, read again. */
interface Snapshot {
  users: UserRow[];
  devices: StaffDeviceRow[];
}

export type InviteActionResult =
  | ({ status: "ok"; link: string; email: string } & Snapshot)
  | { status: "invalid"; errors: InviteErrors }
  | Refusal;
export type RenewInviteActionResult = ({ status: "ok"; link: string } & Snapshot) | Refusal;
export type DeactivateActionResult = ({ status: "ok"; endedSessions: number } & Snapshot) | Refusal;
export type ReactivateActionResult = ({ status: "ok"; state: "active" | "invited" } & Snapshot) | Refusal;
export type ResetTwoFactorActionResult = ({ status: "ok"; endedSessions: number } & Snapshot) | Refusal;
export type EndSessionsActionResult = ({ status: "ok"; ended: number } & Snapshot) | Refusal;
export type ChangeRoleActionResult =
  | ({ status: "ok"; changed: boolean } & Snapshot)
  | { status: "invalid"; errors: RoleErrors }
  | { status: "open_jobs" }
  | Refusal;
export type PermissionsActionResult =
  { status: "ok" | "conflict"; permissions: RolePermissionRow[]; changed: number } | Refusal;
export type RestorePermissionsActionResult =
  { status: "ok"; permissions: RolePermissionRow[]; changed: number } | Refusal;

interface Owner {
  deps: AuthDeps;
  viewer: SignedInViewer;
}

/** The signed-in owner and the sign-in's dependencies, or why not. */
async function owner(): Promise<Owner | Refusal> {
  let viewer: SignedInViewer | null;
  try {
    viewer = await authorize("settings", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  const deps = await authDeps();
  if (!deps || !viewer) return { status: "demo" };
  if (viewer.role !== "owner") return { status: "forbidden" };
  return { deps, viewer };
}

async function run<T>(
  what: string,
  work: (o: Owner, context: ReturnType<typeof auditContextFromRequest>) => Promise<T>,
): Promise<T | Refusal> {
  const o = await owner();
  if ("status" in o) return o;
  try {
    return await work(o, auditContextFromRequest(await headers(), routeActor(o.viewer)));
  } catch (error) {
    if (error instanceof UsersError) {
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      if (error.code === "NOT_FOUND" || error.code === "NOT_ALLOWED" || error.code === "INVALID")
        return { status: "not_allowed" };
    }
    console.error(`[users] ${what} failed:`, errorLabel(error));
    return { status: "error" };
  }
}

const actor = (o: Owner): UsersActor => ({ id: o.viewer.personId, role: o.viewer.role });
const userId = z.uuid();

async function snapshot(o: Owner): Promise<Snapshot> {
  const [people, devices] = await Promise.all([
    listUsers(o.deps.db, actor(o)),
    listStaffDevices(o.deps.db, actor(o)),
  ]);
  return { users: people, devices };
}

// What the forms send: strings only, a bounded size, nothing else.
const inviteInput = z
  .object({
    name: z.string().max(200),
    email: z.string().max(300),
    role: z.string().max(20),
    position: z.string().max(200),
    locale: z.string().max(10),
    work: z.array(z.string().max(20)).max(4),
  })
  .strict();

export async function inviteUserAction(draft: InviteDraft): Promise<InviteActionResult> {
  return run("invitation", async (o, context) => {
    const input = inviteInput.safeParse(draft);
    if (!input.success) return { status: "error" } as const;
    const parsed = parseInvite(input.data as InviteDraft);
    if (!parsed.ok) return { status: "invalid", errors: parsed.errors } as const;
    try {
      const { link } = await inviteUser(o.deps.db, context, actor(o), parsed.value, o.deps.env.baseUrl);
      return { status: "ok", ...(await snapshot(o)), link, email: parsed.value.email } as const;
    } catch (error) {
      if (error instanceof UsersError && error.code === "EMAIL_TAKEN")
        return { status: "invalid", errors: { email: "emailTaken" } } as const;
      throw error;
    }
  });
}

export async function renewInviteAction(id: string): Promise<RenewInviteActionResult> {
  return run("new invitation link", async (o, context) => {
    if (!userId.safeParse(id).success) return { status: "not_allowed" } as const;
    const { link } = await renewInvitation(o.deps.db, context, actor(o), id, o.deps.env.baseUrl);
    return { status: "ok", ...(await snapshot(o)), link } as const;
  });
}

export async function deactivateUserAction(id: string): Promise<DeactivateActionResult> {
  return run("deactivation", async (o, context) => {
    if (!userId.safeParse(id).success) return { status: "not_allowed" } as const;
    const { endedSessions } = await deactivateUser(o.deps.db, context, actor(o), id);
    return { status: "ok", ...(await snapshot(o)), endedSessions } as const;
  });
}

export async function reactivateUserAction(id: string): Promise<ReactivateActionResult> {
  return run("reactivation", async (o, context) => {
    if (!userId.safeParse(id).success) return { status: "not_allowed" } as const;
    const { status } = await reactivateUser(o.deps.db, context, actor(o), id);
    return { status: "ok", ...(await snapshot(o)), state: status } as const;
  });
}

export async function resetTwoFactorAction(id: string): Promise<ResetTwoFactorActionResult> {
  return run("2FA reset", async (o, context) => {
    if (!userId.safeParse(id).success) return { status: "not_allowed" } as const;
    const { endedSessions } = await resetStaffTwoFactor(o.deps.db, context, actor(o), id);
    return { status: "ok", ...(await snapshot(o)), endedSessions } as const;
  });
}

export async function endStaffSessionAction(sessionId: string): Promise<EndSessionsActionResult> {
  return run("device sign-out", async (o, context) => {
    if (!userId.safeParse(sessionId).success) return { status: "not_allowed" } as const;
    const { ended } = await endStaffSession(o.deps.db, context, actor(o), sessionId);
    return { status: "ok", ...(await snapshot(o)), ended } as const;
  });
}

export async function endAllStaffSessionsAction(id: string): Promise<EndSessionsActionResult> {
  return run("sign-out everywhere", async (o, context) => {
    if (!userId.safeParse(id).success) return { status: "not_allowed" } as const;
    const { ended } = await endAllStaffSessions(o.deps.db, context, actor(o), id);
    return { status: "ok", ...(await snapshot(o)), ended } as const;
  });
}

const roleInput = z
  .object({
    role: z.string().max(20),
    position: z.string().max(200),
    work: z.array(z.string().max(20)).max(4),
  })
  .strict();

export async function changeRoleAction(id: string, draft: RoleDraft): Promise<ChangeRoleActionResult> {
  return run("role change", async (o, context) => {
    if (!userId.safeParse(id).success) return { status: "not_allowed" } as const;
    const input = roleInput.safeParse(draft);
    if (!input.success) return { status: "error" } as const;
    const parsed = parseRoleDraft(input.data as RoleDraft);
    if (!parsed.ok) return { status: "invalid", errors: parsed.errors } as const;
    try {
      const { changed } = await changeUserRole(o.deps.db, context, actor(o), id, parsed.value);
      return { status: "ok", ...(await snapshot(o)), changed } as const;
    } catch (error) {
      if (error instanceof UsersError && error.code === "OPEN_JOBS") return { status: "open_jobs" } as const;
      throw error;
    }
  });
}

const cellShape = z.object({ view: z.boolean(), edit: z.boolean(), export: z.boolean() }).strict();
const cellInput = z
  .object({
    role: z.string().max(20),
    module: z.string().max(20),
    from: cellShape,
    cell: cellShape,
  })
  .strict();

type CellValue = { view: boolean; edit: boolean; export: boolean };

export async function setPermissionAction(change: {
  role: Role;
  module: ShellPage;
  /** The cell the screen showed before the click. */
  from: CellValue;
  cell: CellValue;
}): Promise<PermissionsActionResult> {
  return run("permission change", async (o, context) => {
    const input = cellInput.safeParse(change);
    if (!input.success) return { status: "not_allowed" } as const;
    let changed: boolean;
    try {
      ({ changed } = await setPermission(o.deps.db, context, actor(o), {
        role: input.data.role as Role,
        module: input.data.module as ShellPage,
        from: input.data.from,
        cell: input.data.cell,
      }));
    } catch (error) {
      if (error instanceof UsersError && error.code === "CONFLICT")
        return {
          status: "conflict",
          permissions: await listPermissions(o.deps.db, actor(o)),
          changed: 0,
        } as const;
      throw error;
    }
    return {
      status: "ok",
      permissions: await listPermissions(o.deps.db, actor(o)),
      changed: changed ? 1 : 0,
    } as const;
  });
}

export async function restorePermissionsAction(): Promise<RestorePermissionsActionResult> {
  return run("permissions restore", async (o, context) => {
    const { restored } = await restoreDefaultPermissions(o.deps.db, context, actor(o));
    return {
      status: "ok",
      permissions: await listPermissions(o.deps.db, actor(o)),
      changed: restored,
    } as const;
  });
}
