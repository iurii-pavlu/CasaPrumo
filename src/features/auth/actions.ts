"use server";

/**
 * Server actions of the sign-in screens (S-29, B-08, docs/adr/0008-auth.md).
 * In demo mode (no APP_DATABASE_URL or BETTER_AUTH_SECRET) they answer
 * "demo" and the screens keep the clickable prototype. They return only a
 * status: never whether an address has an account, never a token.
 */
import { cookies, headers } from "next/headers";
import type { Role } from "@/demo/types";
import {
  authDeps,
  clearSessionCookie,
  errorLabel,
  requestPasswordReset,
  resetPassword,
  signIn,
  signOut,
  type CookieToSet,
} from "@/server/auth";

async function applyCookies(list: CookieToSet[]): Promise<void> {
  const jar = await cookies();
  for (const { name, value, options } of list) jar.set(name, value, options);
}

export type SignInActionResult =
  { status: "demo" } | { status: "ok"; role: Role } | { status: "invalid" | "rate_limited" | "error" };

export async function signInAction(input: { email: string; password: string }): Promise<SignInActionResult> {
  const deps = await authDeps();
  if (!deps) return { status: "demo" };
  try {
    const result = await signIn(deps, input, await headers());
    if (result.status !== "ok") return { status: result.status };
    await applyCookies(result.cookies);
    return { status: "ok", role: result.role };
  } catch (error) {
    console.error("[auth] sign-in failed:", errorLabel(error));
    return { status: "error" };
  }
}

export async function signOutAction(): Promise<void> {
  const deps = await authDeps();
  if (!deps) return;
  try {
    await applyCookies((await signOut(deps, await headers())).cookies);
  } catch (error) {
    // The cookie goes anyway: this browser is signed out even if the server could not end the row.
    console.error("[auth] sign-out failed:", errorLabel(error));
    await applyCookies(await clearSessionCookie(deps.auth));
  }
}

export type ResetRequestActionResult = { status: "demo" | "sent" | "rate_limited" | "error" };

export async function requestResetAction(input: { email: string }): Promise<ResetRequestActionResult> {
  const deps = await authDeps();
  if (!deps) return { status: "demo" };
  try {
    return await requestPasswordReset(deps, input, await headers());
  } catch (error) {
    console.error("[auth] reset request failed:", errorLabel(error));
    return { status: "error" };
  }
}

export type ResetPasswordActionResult = {
  status: "demo" | "ok" | "invalid_token" | "weak_password" | "rate_limited" | "error";
};

export async function resetPasswordAction(input: {
  token: string;
  password: string;
}): Promise<ResetPasswordActionResult> {
  const deps = await authDeps();
  if (!deps) return { status: "demo" };
  try {
    return await resetPassword(deps, input, await headers());
  } catch (error) {
    console.error("[auth] password reset failed:", errorLabel(error));
    return { status: "error" };
  }
}
