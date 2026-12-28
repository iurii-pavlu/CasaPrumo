/**
 * What a page does with the person asking (B-10). Pure, so every branch is
 * unit-tested; `guardPage` (guard.ts) turns the answer into a redirect.
 */
import type { ContractorWork, Role } from "@/demo/types";
import { canOpenHome, visiblePages, type ShellPage } from "@/lib/permissions";
import { allows, viewableModules, type Action, type PermissionMatrix } from "./matrix";

/**
 * Who may open a page:
 * - `module`: a module of the matrix (`action` defaults to view); `ownerOnly`
 *   for a screen that is the owner's inside a shared module (the Friday review).
 * - `home`: the summary (H-01) for the owner and a manager who has at least one module.
 * - `installerApp`: the phone app `/m` (installers; the owner may look).
 * - `signedIn`: anyone signed in (the developer pages, the shell's frame).
 */
export type PageRule =
  | { module: ShellPage; action?: Action; ownerOnly?: boolean }
  | { home: true }
  | { installerApp: true }
  | { signedIn: true };

export type PageDecision =
  { kind: "allow" } | { kind: "login" } | { kind: "redirect"; to: string } | { kind: "notFound" };

/** The address of a module's screen. */
export function modulePath(module: ShellPage): string {
  return `/${module}`;
}

/** Home has something to show: a role that gets it, with at least one module left open. */
function opensHome(matrix: PermissionMatrix, role: Role): boolean {
  return canOpenHome(role) && viewableModules(matrix, role).length > 0;
}

/**
 * Where a person lands: the installer in the phone app, the owner and a manager
 * on Home, everyone else on the role's usual home (`homeFor` in src/lib/permissions.ts) when the matrix
 * still lets them open it, else the first module it does. Null when none.
 */
export function homeOf(matrix: PermissionMatrix, role: Role): string | null {
  if (role === "installer") return "/m";
  if (opensHome(matrix, role)) return "/home";
  const usual = visiblePages(role).find((module) => allows(matrix, role, module, "view"));
  const first = usual ?? viewableModules(matrix, role)[0];
  return first ? modulePath(first) : null;
}

function allowed(
  rule: PageRule,
  role: Role,
  matrix: PermissionMatrix,
  work: readonly ContractorWork[],
): boolean {
  if ("signedIn" in rule) return true;
  if ("home" in rule) return opensHome(matrix, role);
  if ("installerApp" in rule) return role === "installer" || role === "owner";
  if (rule.ownerOnly && role !== "owner") return false;
  // Social holds a contractor's own posts: only a content contractor has any (A-34b, B-11).
  if (rule.module === "social" && role === "contractor" && !work.includes("content")) return false;
  return allows(matrix, role, rule.module, rule.action ?? "view");
}

/**
 * Signed out: the login screen. Not allowed: the person's own home, or a 404
 * when they have none (or are already there), so a redirect never loops.
 */
export function decidePage(
  rule: PageRule,
  role: Role | null,
  matrix: PermissionMatrix,
  currentPath?: string,
  work: readonly ContractorWork[] = [],
): PageDecision {
  if (!role) return { kind: "login" };
  if (allowed(rule, role, matrix, work)) return { kind: "allow" };
  const home = homeOf(matrix, role);
  if (!home || home === currentPath) return { kind: "notFound" };
  return { kind: "redirect", to: home };
}
