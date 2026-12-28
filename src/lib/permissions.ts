/**
 * Role × screen visibility (docs/03_screens.md §8): the single matrix used by
 * navigation and by screens. Phase B enforces the same rules on the server
 * (docs/BACKEND.md §7); keep both in step.
 */
import type { SectionId } from "@/config/sections";
import type { ContractorWork, Role } from "@/demo/types";

export const roles: readonly Role[] = ["owner", "manager", "installer", "contractor", "accountant"];

/**
 * Pages of the owner shell: the 11 sections, the contractor panel (S-25,
 * `/partner-panel`) and Settings.
 */
export type ShellPage = SectionId | "partner-panel" | "settings";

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
    // Preview of a contractor's panel; Marketing already shows the owner every campaign.
    "partner-panel",
    "settings",
  ],
  // Goals: own tasks only; Orders and Quote without margin.
  manager: ["goals", "orders", "jobs", "marketing", "metrics", "social", "partners", "mailing"],
  // Installers use the phone app (/m) only.
  installer: [],
  // Own campaigns' figures and own report in the contractor panel (A-34a), own posts in
  // Social for a content contractor (A-34b, `canOpenPage`), own tasks in Goals.
  // No Marketing, Metrics or Reports: those show every channel and company totals.
  contractor: ["partner-panel", "social", "goals"],
  // Finance read + export, Reports exports only.
  accountant: ["finance", "reports"],
};

export function canAccess(role: Role, page: ShellPage): boolean {
  return matrix[role].includes(page);
}

export function visiblePages(role: Role): readonly ShellPage[] {
  return matrix[role];
}

/**
 * A page for one person: the role matrix, then what a contractor does. Social
 * opens only for a content contractor (own posts, A-34b); an ad contractor has
 * no posts there. Navigation and the page gate both ask this.
 */
export function canOpenPage(role: Role, page: ShellPage, work: readonly ContractorWork[] = []): boolean {
  if (!canAccess(role, page)) return false;
  if (role === "contractor" && page === "social") return work.includes("content");
  return true;
}

/** Pages one person sees, in matrix order. */
export function pagesFor(role: Role, work: readonly ContractorWork[] = []): ShellPage[] {
  return matrix[role].filter((page) => canOpenPage(role, page, work));
}

/**
 * Home (S-00, H-01): a summary of the sections a person may see, for the two
 * roles that run the company day by day. It is not a module of the matrix: each
 * block follows the right of its own section. The others land where their one
 * summary already is (contractor panel, Finance, the phone app).
 */
export function canOpenHome(role: Role): boolean {
  return role === "owner" || role === "manager";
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
 * the role matrix, so the two cannot drift. The contractor downloads only
 * their own report, from the contractor panel (`canSeeContractorPanel`).
 * Phase B checks the same rule in the reports service (docs/BACKEND.md §7).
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

/**
 * Contractor panel (S-25): spend → leads → quotes → orders → revenue, CAC and
 * ROAS of one contractor's campaigns, their tasks and their report. A
 * contractor opens their own panel only; the owner opens any contractor's.
 * Rows are limited too (docs/BACKEND.md §7 row-level access): the panel's
 * data function returns nothing else, and Phase B repeats the rule in the
 * repository layer and Postgres RLS.
 */
export function canSeeContractorPanel(role: Role, viewerId: string, contractorId: string): boolean {
  if (!canAccess(role, "partner-panel")) return false;
  return role === "owner" || (role === "contractor" && viewerId === contractorId);
}

/** Order margin in the quote is owner-only (docs/03_screens.md S-10). */
export function canSeeMargin(role: Role): boolean {
  return role === "owner";
}

/** LGPD data export and erasure on request are owner-only (docs/03_screens.md S-05). */
export function canManageClientData(role: Role): boolean {
  return role === "owner";
}

/**
 * Users, invitations, deactivation and remote sign-out (Settings → «Пользователи
 * и права», S-24) are the owner's (docs/BACKEND.md §7, §16). The user rules
 * check it before every change, not only the screen.
 */
export function canManageUsers(role: Role): boolean {
  return role === "owner";
}

/**
 * Planner drafts (S-02): only the owner approves, edits or rejects what the
 * AI proposes; the AI never writes business records itself (docs/BACKEND.md
 * §1 rule 8, `ai_drafts.approved_by` in §2). Phase B checks the same rule in
 * the drafts service before any approve or reject.
 */
export function canApprovePlannerDrafts(role: Role): boolean {
  return role === "owner";
}

/**
 * Taking a client's photo out of the panel (Marketing → «Портфолио», C-03) is the
 * owner's: the manager sees the portfolio and records the client's answer. The
 * download checks the same rule on the server.
 */
export function canDownloadPortfolio(role: Role): boolean {
  return role === "owner";
}

/** The Friday review with its KR check-ins is owner-only (docs/03_screens.md S-03). */
export function canSeeFridayReview(role: Role): boolean {
  return role === "owner";
}

/** «Первые шаги», the whole launch plan: the owner's, and a manager reads it (docs/03_screens.md S-03a). */
export function canSeeFirstSteps(role: Role): boolean {
  return role === "owner" || role === "manager";
}

/** Sprints, objectives and key results are the owner's to change and to mark (BACKEND §4.13). */
export function canEditOkrs(role: Role): boolean {
  return role === "owner";
}

/**
 * Roles that must use TOTP 2FA (authenticator app, e.g. Google Authenticator)
 * at every sign-in: all of them (owner decision 13/12/2026, docs/BACKEND.md §7).
 */
export function requiresTwoFactor(role: Role): boolean {
  return roles.includes(role);
}

// ── Role × module × view/edit/export (`role_permissions`, docs/BACKEND.md §2) ──

/** One cell of the permission matrix. */
export interface ModuleAccess {
  view: boolean;
  edit: boolean;
  export: boolean;
}

/** A cell that applies to part of a module only (docs/03_screens.md §8). */
export type AccessScope =
  "ownTasks" | "ownCampaigns" | "ownPosts" | "noMargin" | "noTerms" | "readExport" | "exportsOnly";

/**
 * Modules the manager changes: what docs/PLANNER_DEV.md §4 lets the manager
 * do (clients and orders, the schedule, client messaging), own tasks in
 * Goals, and the partner list without contract terms (A-30,
 * `canEditPartnerTerms`). Marketing since C-01: the manager creates and
 * closes ad campaigns (the owner's decision of 27/12/2026, Phase C plan).
 * Metrics and Social are read-only for the manager: §4 gives no change there,
 * and threshold rules are the owner's (docs/BACKEND.md §20.4).
 */
const managerEdits: readonly ShellPage[] = ["goals", "orders", "jobs", "marketing", "partners", "mailing"];

function canEditModule(role: Role, page: ShellPage): boolean {
  switch (page) {
    case "finance":
      return canEditFinance(role);
    case "settings":
      return canEditSettings(role);
    case "partner-panel":
      // A read-only view: campaigns are changed in the ad platforms, tasks in Goals.
      return false;
    case "team":
    case "metrics":
    case "reports":
      return role === "owner";
    case "goals":
      // The contractor ticks off own tasks.
      return role === "owner" || role === "manager" || role === "contractor";
    default:
      // Social included: the content contractor reads own posts, the owner schedules them (A-34b).
      return role === "owner" || (role === "manager" && managerEdits.includes(page));
  }
}

/**
 * Exports that exist: Finance CSVs, report exports, a client's LGPD data export
 * (Orders) and the contractor's own campaign report (contractor panel).
 */
function canExportModule(role: Role, page: ShellPage): boolean {
  switch (page) {
    case "finance":
      return canExportFinance(role);
    case "reports":
      return canBuildReports(role);
    case "orders":
      return canManageClientData(role);
    case "partner-panel":
      return role === "owner" || role === "contractor";
    default:
      return false;
  }
}

/**
 * View, edit and export of one module for one role, built from the same
 * functions the screens use, so Settings → «Пользователи и права» cannot
 * show a right the app does not give. No view means no edit and no export.
 */
export function moduleAccess(role: Role, page: ShellPage): ModuleAccess {
  if (!canAccess(role, page)) return { view: false, edit: false, export: false };
  return { view: true, edit: canEditModule(role, page), export: canExportModule(role, page) };
}

/** Where a role sees only part of a module; null for the whole module or no access. */
export function accessScope(role: Role, page: ShellPage): AccessScope | null {
  if (!canAccess(role, page)) return null;
  if (page === "goals" && (role === "manager" || role === "contractor")) return "ownTasks";
  if (page === "partner-panel" && role === "contractor") return "ownCampaigns";
  if (page === "social" && role === "contractor") return "ownPosts";
  if (page === "orders" && !canSeeMargin(role)) return "noMargin";
  if (page === "partners" && !canEditPartnerTerms(role)) return "noTerms";
  if (page === "finance" && role === "accountant") return "readExport";
  if (page === "reports" && role === "accountant") return "exportsOnly";
  return null;
}

/** Every module of the owner shell, in dock order, then the contractor panel and Settings. */
export const shellPages: readonly ShellPage[] = matrix.owner;

/** One row of `role_permissions` (role, module, can_view, can_edit, can_export). */
export interface RolePermissionRow {
  role: Role;
  module: ShellPage;
  canView: boolean;
  canEdit: boolean;
  canExport: boolean;
}

/** The whole matrix as `role_permissions` rows: the Phase B seed and the Settings screen read it. */
export function rolePermissionRows(): RolePermissionRow[] {
  return roles.flatMap((role) =>
    shellPages.map((module) => {
      const access = moduleAccess(role, module);
      return { role, module, canView: access.view, canEdit: access.edit, canExport: access.export };
    }),
  );
}

/** Where a role lands after switching to it. */
export function homeFor(role: Role): string {
  if (role === "installer") return "/m";
  if (canOpenHome(role)) return "/home";
  return `/${matrix[role][0] ?? "goals"}`;
}

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (roles as readonly string[]).includes(value);
}
