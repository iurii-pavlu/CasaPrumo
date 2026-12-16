"use server";

/**
 * Server actions of the sign-in screens (S-29, B-08, B-09, docs/adr/0008-auth.md,
 * docs/adr/0012-two-factor.md).
 * In demo mode (no APP_DATABASE_URL or BETTER_AUTH_SECRET) they answer
 * "demo" and the screens keep the clickable prototype. They return only a
 * status: never whether an address has an account, never a token. The one
 * exception is a new authenticator secret at enrolment (B-09), sent only to
 * the browser whose password was just checked and that must scan it.
 */
import { cookies, headers } from "next/headers";
import { after } from "next/server";
import type { Role } from "@/demo/types";
import {
  acceptInvitation,
  authDeps,
  clearSessionCookie,
  errorLabel,
  requestPasswordReset,
  resetPassword,
  secondFactorState,
  signIn,
  signOut,
  submitSecondFactor,
  type CookieToSet,
  type SecondFactorState,
  notifyNewDevice,
} from "@/server/auth";
import { resolveTelegramClient } from "@/server/telegram";

async function applyCookies(list: CookieToSet[]): Promise<void> {
  const jar = await cookies();
  for (const { name, value, options } of list) jar.set(name, value, options);
}

/** `second_factor`: the password was right, the code screen comes next (B-09). */
export type SignInActionResult = { status: "demo" | "second_factor" | "invalid" | "rate_limited" | "error" };

export async function signInAction(input: { email: string; password: string }): Promise<SignInActionResult> {
  const deps = await authDeps();
  if (!deps) return { status: "demo" };
  try {
    const result = await signIn(deps, input, await headers());
    if (result.status !== "second_factor") return { status: result.status };
    await applyCookies(result.cookies);
    return { status: "second_factor" };
  } catch (error) {
    console.error("[auth] sign-in failed:", errorLabel(error));
    return { status: "error" };
  }
}

/**
 * What the code screen shows (B-09): the code field, the enrolment of a new
 * phone (secret and its otpauth address, for this browser only), or "none"
 * when this browser owes no code (back to the password).
 */
export type SecondFactorStateActionResult = { status: "demo" | "error" } | SecondFactorState;

export async function secondFactorStateAction(): Promise<SecondFactorStateActionResult> {
  const deps = await authDeps();
  if (!deps) return { status: "demo" };
  try {
    return await secondFactorState(deps, await headers());
  } catch (error) {
    console.error("[auth] 2FA state failed:", errorLabel(error));
    return { status: "error" };
  }
}

export type SecondFactorActionResult =
  | { status: "demo" | "expired" | "too_many" | "rate_limited" | "error" }
  | { status: "invalid"; attemptsLeft: number }
  | { status: "ok"; role: Role; backupCodes: string[] | null };

export async function submitSecondFactorAction(input: { code: string }): Promise<SecondFactorActionResult> {
  const deps = await authDeps();
  if (!deps) return { status: "demo" };
  try {
    const result = await submitSecondFactor(deps, input, await headers());
    if (result.status !== "ok") return result;
    await applyCookies(result.cookies);
    const newDevice = result.newDevice;
    // B-09b: the owner hears of a sign-in from a new browser, after the answer has gone out.
    if (newDevice)
      after(async () => {
        try {
          const { client } = await resolveTelegramClient(deps.db);
          await notifyNewDevice(deps.db, client, newDevice);
        } catch (error) {
          console.error("[auth] new-device message failed:", errorLabel(error));
        }
      });
    return { status: "ok", role: result.role, backupCodes: result.backupCodes };
  } catch (error) {
    console.error("[auth] 2FA check failed:", errorLabel(error));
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

export type AcceptInvitationActionResult = ResetPasswordActionResult;

/** The invited person's first password from the owner's link (B-12); signed out by design. */
export async function acceptInvitationAction(input: {
  token: string;
  password: string;
}): Promise<AcceptInvitationActionResult> {
  const deps = await authDeps();
  if (!deps) return { status: "demo" };
  try {
    return await acceptInvitation(deps, input, await headers());
  } catch (error) {
    console.error("[auth] invitation failed:", errorLabel(error));
    return { status: "error" };
  }
}
