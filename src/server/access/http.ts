/**
 * The gate of a route handler (B-10): `authorize` plus the answers of
 * docs/BACKEND.md §6 (`{ error: { code, message } }`) and the CSRF rule of
 * §14 for downloads, which write to the journal and so must not start from a
 * link on another site.
 */
import { NextResponse, type NextRequest } from "next/server";
import type { ShellPage } from "@/lib/permissions";
import { AccessDenied, authorize } from "./guard";
import type { Action } from "./matrix";
import type { SignedInViewer } from "./session";

export function apiError(status: number, code: string, message: string): NextResponse {
  return NextResponse.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/** A request started by another site's page (a link, a form, an image). Browsers send `Sec-Fetch-Site`. */
export function isCrossSite(request: Pick<NextRequest, "headers">): boolean {
  const site = request.headers.get("sec-fetch-site");
  return site !== null && site !== "same-origin" && site !== "none";
}

export type RouteAccess = { ok: true; viewer: SignedInViewer | null } | { ok: false; response: NextResponse };

/** Cross-site → 403, signed out → 401, role may not → 403; else the person (null in the demo). */
export async function authorizeRoute(
  request: NextRequest,
  module: ShellPage,
  action: Action,
): Promise<RouteAccess> {
  if (isCrossSite(request)) {
    return { ok: false, response: apiError(403, "CROSS_SITE", "Downloads start from the panel itself.") };
  }
  try {
    return { ok: true, viewer: await authorize(module, action) };
  } catch (error) {
    if (!(error instanceof AccessDenied)) throw error;
    return {
      ok: false,
      response:
        error.status === 401
          ? apiError(401, "SIGNED_OUT", "Sign in first.")
          : apiError(403, "FORBIDDEN", "This role may not do this."),
    };
  }
}

/** The journal's actor for a request the route authorised. */
export function routeActor(viewer: SignedInViewer | null) {
  return { actorType: "user" as const, actorId: viewer?.personId ?? null, actorRole: viewer?.role ?? null };
}
