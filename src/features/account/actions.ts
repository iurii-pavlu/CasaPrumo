"use server";

/**
 * Server actions of «Безопасность входа» (B-09b): the person's own devices
 * and password. Every signed-in role may call them for their own account
 * only; the services read the person from this browser's session, never
 * from the browser's input. In the demo they answer "demo".
 */
import { headers } from "next/headers";
import { authorize } from "@/server/access";
import {
  authDeps,
  changeOwnPassword,
  endOtherSessions,
  endOwnSession,
  errorLabel,
  type ChangePasswordResult,
  type EndSessionResult,
} from "@/server/auth";

export type EndSessionActionResult = EndSessionResult | { status: "demo" | "error" };

export async function endSessionAction(sessionId: string): Promise<EndSessionActionResult> {
  await authorize({ signedIn: true });
  const deps = await authDeps();
  if (!deps) return { status: "demo" };
  try {
    return await endOwnSession(deps, await headers(), sessionId);
  } catch (error) {
    console.error("[account] sign-out of a device failed:", errorLabel(error));
    return { status: "error" };
  }
}

export async function endOtherSessionsAction(): Promise<EndSessionActionResult> {
  await authorize({ signedIn: true });
  const deps = await authDeps();
  if (!deps) return { status: "demo" };
  try {
    return await endOtherSessions(deps, await headers());
  } catch (error) {
    console.error("[account] sign-out of other devices failed:", errorLabel(error));
    return { status: "error" };
  }
}

export type ChangePasswordActionResult = ChangePasswordResult | { status: "demo" | "error" };

export async function changePasswordAction(input: {
  current: string;
  next: string;
  code: string;
}): Promise<ChangePasswordActionResult> {
  await authorize({ signedIn: true });
  const deps = await authDeps();
  if (!deps) return { status: "demo" };
  try {
    return await changeOwnPassword(deps, await headers(), input);
  } catch (error) {
    console.error("[account] password change failed:", errorLabel(error));
    return { status: "error" };
  }
}
