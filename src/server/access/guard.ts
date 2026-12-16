/**
 * The two gates every page, route handler and server action goes through
 * (B-10, docs/BACKEND.md §7, docs/PLANNER_DEV.md §4 "permissions are
 * enforced server-side"). In the demo (invented data, `CP_AUTH_MODE` rules in
 * src/server/auth/config.ts) they let everything through and the screens'
 * own role picker decides, as in Phase A.
 *
 * Call them before reading any data: a screen that loads rows first and asks
 * second has already sent them to the browser.
 */
import { notFound, redirect } from "next/navigation";
import type { ShellPage } from "@/lib/permissions";
import { decidePage, type PageRule } from "./decide";
import { AccessDenied } from "./errors";
import { allows, type Action } from "./matrix";
import { requestAccess, type SignedInViewer } from "./session";

export { AccessDenied };

/**
 * Gate of a page or layout. Signed out: to /login. Not allowed: to the
 * person's home (or a 404). Returns the person, or null in the demo.
 */
export async function guardPage(rule: PageRule, currentPath?: string): Promise<SignedInViewer | null> {
  const access = await requestAccess();
  if (access.mode === "demo") return null;
  const decision = decidePage(
    rule,
    access.viewer?.role ?? null,
    access.matrix,
    currentPath,
    access.viewer?.work,
  );
  if (decision.kind === "login") redirect("/login");
  if (decision.kind === "redirect") redirect(decision.to);
  if (decision.kind === "notFound") notFound();
  return access.viewer;
}

/**
 * Gate of a route handler or server action that reads or changes `module`.
 * Returns the person (the journal's actor), or null in the demo; throws
 * `AccessDenied` otherwise. `{ installerApp: true }` is the phone app's gate
 * (installers and the owner, as `guardPage`): the installer has no module in
 * the matrix, and the service behind it checks the job is the person's own.
 */
export async function authorize(module: ShellPage, action: Action): Promise<SignedInViewer | null>;
export async function authorize(rule: { installerApp: true }): Promise<SignedInViewer | null>;
/** `{ signedIn: true }`: anyone signed in, for their own account (B-09b: devices, password). */
export async function authorize(rule: { signedIn: true }): Promise<SignedInViewer | null>;
export async function authorize(
  target: ShellPage | { installerApp: true } | { signedIn: true },
  action?: Action,
): Promise<SignedInViewer | null> {
  const access = await requestAccess();
  if (access.mode === "demo") return null;
  if (!access.viewer) throw new AccessDenied(401);
  const allowed =
    typeof target === "object"
      ? decidePage(target, access.viewer.role, access.matrix).kind === "allow"
      : allows(access.matrix, access.viewer.role, target, action ?? "view");
  if (!allowed) throw new AccessDenied(403);
  return access.viewer;
}
