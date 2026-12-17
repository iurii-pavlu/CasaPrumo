/**
 * Rules of Settings → «Пользователи и права» (S-24, A-28b), pure so the Phase B
 * users service reuses them (docs/BACKEND.md §7).
 *
 * - Screens read users and devices only through `usersFor` / `devicesFor`:
 *   a role that may not manage users gets no rows, even if a screen forgets
 *   to hide the tab.
 * - Every change checks `canManageUsers` (owner only) itself.
 * - Users are deactivated, never deleted: their history stays, their access
 *   and every device session end at once.
 * - Every change returns its journal entry (`audit`), like the other
 *   settings rules return their changes; Phase B writes it in the same
 *   transaction.
 * - Nothing here takes, keeps or returns a password or a 2FA secret.
 */
import type { AuditAction } from "@/demo/journal";
import type { AppUser, UserDevice } from "@/demo/users";
import type { ContractorWork, Role } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { isLocale } from "@/i18n/config";
import { canManageUsers, requiresTwoFactor } from "@/lib/permissions";

/**
 * What one change writes to the journal in Phase B (docs/BACKEND.md §3.7,
 * §8.1): section Settings, actor = the owner, in the same transaction as the
 * change. Ids only: no e-mail, password or 2FA secret goes into the entry.
 */
export interface UserAuditEntry {
  section: "settings";
  action: Extract<AuditAction, "create" | "update" | "delete">;
  entity: { type: "user" | "device"; id: string };
  change: "invited" | "deactivated" | "reactivated" | "signedOut";
  /** Device sessions ended by the change (deactivation, remote sign-out). */
  signedOut?: number;
}

function assertOwner(role: Role, what: string): void {
  if (!canManageUsers(role)) throw new Error(`Role ${role} cannot change ${what}`);
}

export function usersFor(role: Role, users: readonly AppUser[]): readonly AppUser[] {
  return canManageUsers(role) ? users : [];
}

export function devicesFor(role: Role, devices: readonly UserDevice[]): readonly UserDevice[] {
  return canManageUsers(role) ? devices : [];
}

/** What the users table shows: an active user who never signed in is still invited. */
export type UserState = "active" | "invited" | "inactive";

export function userState(user: AppUser): UserState {
  return user.status;
}

/** 2FA column: on, required but not on yet, or optional (no role is optional since 13/12/2026). */
export type TwoFactorState = "on" | "required" | "optional";

export function twoFactorState(user: AppUser): TwoFactorState {
  if (user.totpEnabled) return "on";
  return requiresTwoFactor(user.role) ? "required" : "optional";
}

// ── Invitations ───────────────────────────────────────────────────────────

/** One owner per company: the owner role is never handed out by invitation. */
export const invitableRoles: readonly Role[] = ["manager", "installer", "contractor", "accountant"];

export interface InviteDraft {
  name: string;
  email: string;
  role: Role | "";
  position: string;
  locale: Locale;
  /** Contractors only: ads, content or both (B-11: Social opens to content). */
  work: ContractorWork[];
}

export type InviteError =
  | "nameRequired"
  | "nameTooLong"
  | "emailInvalid"
  | "emailTaken"
  | "roleRequired"
  | "positionRequired"
  | "positionTooLong"
  | "workRequired";
export type InviteErrors = Partial<Record<keyof InviteDraft, InviteError>>;

export const emptyInvite: InviteDraft = {
  name: "",
  email: "",
  role: "",
  position: "",
  locale: "pt-BR",
  work: [],
};

export const NAME_MAX = 80;
export const POSITION_MAX = 60;
const EMAIL_MAX = 254;
const contractorWorks: readonly ContractorWork[] = ["ads", "content"];

/** Plain check of the shape; the invitation link proves the address works. */
export function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function normalEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function validateInvite(draft: InviteDraft, users: readonly AppUser[]): InviteErrors {
  const errors: InviteErrors = {};
  const name = draft.name.trim();
  if (!name) errors.name = "nameRequired";
  else if (name.length > NAME_MAX) errors.name = "nameTooLong";
  const email = normalEmail(draft.email);
  if (!isEmail(email) || email.length > EMAIL_MAX) errors.email = "emailInvalid";
  // A deactivated user keeps the address: turn them on again instead.
  else if (users.some((u) => normalEmail(u.email) === email)) errors.email = "emailTaken";
  if (!draft.role || !invitableRoles.includes(draft.role)) errors.role = "roleRequired";
  else if (draft.role === "contractor" && !draft.work.some((w) => contractorWorks.includes(w)))
    errors.work = "workRequired";
  const position = draft.position.trim();
  if (!position) errors.position = "positionRequired";
  else if (position.length > POSITION_MAX) errors.position = "positionTooLong";
  return errors;
}

/** A checked invitation, ready for the users service (B-12). */
export interface InviteInput {
  name: string;
  email: string;
  role: Exclude<Role, "owner">;
  position: string;
  locale: Locale;
  contractorWork: ContractorWork[];
}

/**
 * The server's check of what the form sent (B-12): the same rules as the
 * screen, without the list of addresses (the database refuses a taken one).
 * Contractor work is kept only for contractors, without repeats.
 */
export function parseInvite(
  draft: InviteDraft,
): { ok: true; value: InviteInput } | { ok: false; errors: InviteErrors } {
  const errors = validateInvite(draft, []);
  if (Object.keys(errors).length > 0 || !draft.role || draft.role === "owner" || !isLocale(draft.locale))
    return { ok: false, errors: Object.keys(errors).length > 0 ? errors : { role: "roleRequired" } };
  return {
    ok: true,
    value: {
      name: draft.name.trim(),
      email: normalEmail(draft.email),
      role: draft.role,
      position: draft.position.trim(),
      locale: draft.locale,
      contractorWork:
        draft.role === "contractor" ? contractorWorks.filter((w) => draft.work.includes(w)) : [],
    },
  };
}

/**
 * Adds the invited user: active, never signed in, 2FA off (the manager is
 * asked to turn it on at the first sign-in). Phase B sends the invitation
 * link by e-mail; the prototype sends nothing.
 */
export function inviteUser(
  role: Role,
  users: readonly AppUser[],
  draft: InviteDraft,
  newId: string,
): { users: AppUser[]; user: AppUser; audit: UserAuditEntry } {
  assertOwner(role, "users");
  if (Object.keys(validateInvite(draft, users)).length > 0) throw new Error("Invitation is not valid");
  if (!draft.role || !isLocale(draft.locale)) throw new Error("Invitation is not valid");
  const name = draft.name.trim();
  const position = draft.position.trim();
  const user: AppUser = {
    id: newId,
    name: { ru: name, "pt-BR": name },
    email: normalEmail(draft.email),
    role: draft.role,
    position: { ru: position, "pt-BR": position },
    status: "invited",
    locale: draft.locale,
    totpEnabled: false,
    lastLoginAt: null,
    contractorWork: draft.role === "contractor" ? [...draft.work] : [],
  };
  return {
    users: [...users, user],
    user,
    audit: {
      section: "settings",
      action: "create",
      entity: { type: "user", id: user.id },
      change: "invited",
    },
  };
}

// ── Deactivation and devices ──────────────────────────────────────────────

/** The owner cannot lock themselves out from the panel. */
export function canDeactivate(user: AppUser): boolean {
  return user.role !== "owner" && user.status !== "inactive";
}

/**
 * Turns the user off: status inactive and every device signed out in the
 * same step (docs/BACKEND.md §7: access ends at once, history stays). The
 * user's records are not touched.
 */
export function deactivateUser(
  role: Role,
  users: readonly AppUser[],
  devices: readonly UserDevice[],
  userId: string,
): { users: AppUser[]; devices: UserDevice[]; signedOut: number; audit: UserAuditEntry } {
  assertOwner(role, "users");
  const target = users.find((u) => u.id === userId);
  if (!target) throw new Error(`Unknown user ${userId}`);
  if (!canDeactivate(target)) throw new Error(`User ${userId} cannot be deactivated`);
  const kept = devices.filter((d) => d.userId !== userId);
  const signedOut = devices.length - kept.length;
  return {
    users: users.map((u) => (u.id === userId ? { ...u, status: "inactive" } : u)),
    devices: kept,
    signedOut,
    audit: {
      section: "settings",
      action: "update",
      entity: { type: "user", id: userId },
      change: "deactivated",
      signedOut,
    },
  };
}

/** Gives access back; the user signs in again (and sets up 2FA if required). */
export function reactivateUser(
  role: Role,
  users: readonly AppUser[],
  userId: string,
): { users: AppUser[]; audit: UserAuditEntry | null } {
  assertOwner(role, "users");
  const target = users.find((u) => u.id === userId);
  if (!target) throw new Error(`Unknown user ${userId}`);
  if (target.status === "active") return { users: [...users], audit: null };
  return {
    users: users.map((u) => (u.id === userId ? { ...u, status: u.lastLoginAt ? "active" : "invited" } : u)),
    audit: {
      section: "settings",
      action: "update",
      entity: { type: "user", id: userId },
      change: "reactivated",
    },
  };
}

/** Remote sign-out of one device. The device this page is open on is not signed out from the list. */
export function signOutDevice(
  role: Role,
  devices: readonly UserDevice[],
  deviceId: string,
): { devices: UserDevice[]; audit: UserAuditEntry } {
  assertOwner(role, "devices");
  const target = devices.find((d) => d.id === deviceId);
  if (!target) throw new Error(`Unknown device ${deviceId}`);
  if (target.current) throw new Error("The current device cannot sign itself out here");
  return {
    devices: devices.filter((d) => d.id !== deviceId),
    audit: {
      section: "settings",
      action: "delete",
      entity: { type: "device", id: deviceId },
      change: "signedOut",
      signedOut: 1,
    },
  };
}

// ── Role, position and contractor work (B-12c) ─────────────────────────────

/** The form of «Изменить роль»: a staff member's role, position and, for a contractor, their work. */
export interface RoleDraft {
  role: Role | "";
  position: string;
  work: ContractorWork[];
}

export type RoleErrors = Partial<Record<keyof RoleDraft, InviteError>>;

/** The form as the person stands now. */
export function roleDraftOf(user: AppUser, locale: Locale): RoleDraft {
  return {
    role: user.role,
    position: user.position[locale] ?? "",
    work: user.role === "contractor" ? [...(user.contractorWork ?? [])] : [],
  };
}

/** The role can be changed on a staff member who still has access or an open invitation. */
export function canChangeRole(user: AppUser): boolean {
  return user.role !== "owner" && user.status !== "inactive";
}

/** The same rules as an invitation: never the owner role, work for a contractor, a position. */
export function validateRoleDraft(draft: RoleDraft): RoleErrors {
  const errors: RoleErrors = {};
  if (!draft.role || !invitableRoles.includes(draft.role)) errors.role = "roleRequired";
  else if (draft.role === "contractor" && !draft.work.some((w) => contractorWorks.includes(w)))
    errors.work = "workRequired";
  const position = draft.position.trim();
  if (!position) errors.position = "positionRequired";
  else if (position.length > POSITION_MAX) errors.position = "positionTooLong";
  return errors;
}

/** A checked role change, ready for the users service. */
export interface RoleInput {
  role: Exclude<Role, "owner">;
  position: string;
  contractorWork: ContractorWork[];
}

/** The server's check of what the form sent; contractor work kept for contractors only, in a fixed order. */
export function parseRoleDraft(
  draft: RoleDraft,
): { ok: true; value: RoleInput } | { ok: false; errors: RoleErrors } {
  const errors = validateRoleDraft(draft);
  if (Object.keys(errors).length > 0 || !draft.role || draft.role === "owner")
    return { ok: false, errors: Object.keys(errors).length > 0 ? errors : { role: "roleRequired" } };
  return {
    ok: true,
    value: {
      role: draft.role,
      position: draft.position.trim(),
      contractorWork:
        draft.role === "contractor" ? contractorWorks.filter((w) => draft.work.includes(w)) : [],
    },
  };
}
