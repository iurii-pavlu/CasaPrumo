/**
 * Role × screen visibility (docs/03_screens.md §8): the single matrix used by
 * navigation and by screens. Phase B enforces the same rules on the server
 * (docs/BACKEND.md §7); keep both in step.
 */
import type { SectionId } from "@/config/sections";
import type { Role } from "@/demo/types";

export const roles: readonly Role[] = ["owner", "manager", "installer", "contractor", "accountant"];

/** Pages of the owner shell: the 11 sections plus Settings. */
export type ShellPage = SectionId | "settings";

const matrix: Record<Role, readonly ShellPage[]> = {
  owner: [
    "goals",
    "orders",
    "jobs",
    "finance",
    "team",
    "marketing",
    "metrics",
    "social",
    "partners",
    "mailing",
    "reports",
    "settings",
  ],
  // Goals: own tasks only; Orders and Quote without margin.
  manager: ["goals", "orders", "jobs", "marketing", "metrics", "social", "partners", "mailing"],
  // Installers use the phone app (/m) only.
  installer: [],
  // Goals: own tasks; marketing figures come with the contractor panel (A-34).
  contractor: ["goals"],
  // Finance read + export, Reports exports only.
  accountant: ["finance", "reports"],
};

export function canAccess(role: Role, page: ShellPage): boolean {
  return matrix[role].includes(page);
}

export function visiblePages(role: Role): readonly ShellPage[] {
  return matrix[role];
}

/** Cash in the top bar is a finance figure. */
export function canSeeCash(role: Role): boolean {
  return canAccess(role, "finance");
}

/**
 * Finance writes (new ledger entry) are owner-only; the accountant reads and
 * exports (docs/03_screens.md S-14). Phase B checks the same rule in the
 * finance service before any write (docs/BACKEND.md §1, §7).
 */
export function canEditFinance(role: Role): boolean {
  return role === "owner";
}

/**
 * Finance exports (ledger CSV, accountant package CSV): the owner and the
 * accountant, whose Finance is otherwise read-only (docs/03_screens.md S-14,
 * §8). Phase B writes an `export` audit event for each (docs/BACKEND.md §3.7).
 */
export function canExportFinance(role: Role): boolean {
  return role === "owner" || role === "accountant";
}

/**
 * The activity journal and the backup status are owner-only; the accountant
 * gets report exports only (docs/03_screens.md S-21, §8). Phase B applies
 * the same rule to the journal API (docs/BACKEND.md §7, §8.1).
 */
export function canSeeJournal(role: Role): boolean {
  return role === "owner";
}

/**
 * Report builder (S-22): the owner builds and exports; the accountant opens
 * Reports for exports only (docs/03_screens.md §8). Follows the Reports row of
 * the role matrix, so the two cannot drift. The contractor's own report comes
 * with the contractor panel (A-34). Phase B checks the same rule in the
 * reports service (docs/BACKEND.md §7).
 */
export function canBuildReports(role: Role): boolean {
  return canAccess(role, "reports");
}

/** AI usage per person and day (S-23) is owner-only, like the journal. */
export function canSeeAiUsage(role: Role): boolean {
  return role === "owner";
}

/**
 * Settings (AI connections, keys, Telegram, notification rules, server) are
 * read and changed by the owner only (docs/BACKEND.md §16). The settings
 * rules check it before every write, not only the screen.
 */
export function canEditSettings(role: Role): boolean {
  return role === "owner";
}

/**
 * Partners (S-19): owner and manager keep the list and add partners. Contract
 * terms (commission, B2B prices) are money terms and owner-only, like other
 * finance writes. Phase B checks the same rule in the partners service
 * (docs/BACKEND.md §7).
 */
export function canEditPartnerTerms(role: Role): boolean {
  return role === "owner";
}

/** Order margin in the quote is owner-only (docs/03_screens.md S-10). */
export function canSeeMargin(role: Role): boolean {
  return role === "owner";
}

/** LGPD data export and erasure on request are owner-only (docs/03_screens.md S-05). */
export function canManageClientData(role: Role): boolean {
  return role === "owner";
}

/** Where a role lands after switching to it. */
export function homeFor(role: Role): string {
  if (role === "installer") return "/m";
  return `/${matrix[role][0] ?? "goals"}`;
}

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (roles as readonly string[]).includes(value);
}
