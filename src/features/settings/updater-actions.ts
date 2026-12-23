"use server";

/**
 * Server actions of Settings → «Сервер и обновления» (B-43b, docs/BACKEND.md
 * §18): check for updates, install a version, go back to the previous one,
 * restart the server. Owner only (also enforced by row-level security). Install,
 * rollback and reboot first re-check the owner's password and 2FA code (§18.2);
 * the code is used up in the same transaction that records the request, so it
 * works once. The command itself goes to the updater agent through the worker;
 * the screen follows it from the database. In the demo the actions answer "demo".
 */
import { headers } from "next/headers";
import { z } from "zod";
import { setRowScope, rowScopeOf } from "@/server/access/rows";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { authDeps, confirmIdentity, errorLabel } from "@/server/auth";
import { appDb, dataSource } from "@/server/repositories";
import { requestUpdaterCommand, UpdaterError, type UpdaterCommand } from "@/server/updater/service";

export type UpdaterActionResult =
  | { status: "ok"; requestId: string }
  | {
      status:
        | "demo"
        | "signed_out"
        | "forbidden"
        | "busy"
        | "invalid"
        | "wrong_password"
        | "wrong_code"
        | "rate_limited"
        | "stale"
        | "error";
    };

/** The 2FA code was used up meanwhile (another tab): rolls the transaction back. */
class CodeUsed extends Error {}

const confirmInput = z.object({ password: z.string().max(200), code: z.string().max(64) }).strict();

async function send(
  command: UpdaterCommand,
  args: Record<string, unknown>,
  confirm: unknown,
): Promise<UpdaterActionResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("settings", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  if (!viewer) return { status: "signed_out" };
  if (viewer.role !== "owner") return { status: "forbidden" };

  try {
    const incoming = await headers();
    let useUp: ((tx: Parameters<typeof setRowScope>[0]) => Promise<boolean>) | null = null;
    if (command !== "check") {
      const parsed = confirmInput.safeParse(confirm);
      if (!parsed.success) return { status: "invalid" };
      const deps = await authDeps();
      if (!deps) return { status: "demo" };
      const identity = await confirmIdentity(deps, incoming, parsed.data, commandLabel[command]);
      if (identity.status !== "ok") return { status: identity.status };
      if (identity.current.userId !== viewer.personId) return { status: "signed_out" };
      useUp = identity.useUp;
    }
    const db = await appDb();
    const context = auditContextFromRequest(incoming, routeActor(viewer));
    return await withAudit(db, context, async (tx, audit) => {
      // The code works once: a second tab with the same code is refused here (nothing is committed).
      if (useUp && !(await useUp(tx))) throw new CodeUsed();
      await setRowScope(tx, rowScopeOf(viewer));
      const { id } = await requestUpdaterCommand(tx, audit, viewer.personId, command, args);
      return { status: "ok", requestId: id } as const;
    });
  } catch (error) {
    if (error instanceof CodeUsed) return { status: "wrong_code" };
    if (error instanceof UpdaterError)
      return { status: error.code === "BUSY" ? "busy" : error.code === "STALE" ? "stale" : "invalid" };
    console.error(`[settings] updater ${command} failed:`, errorLabel(error));
    return { status: "error" };
  }
}

const commandLabel: Record<Exclude<UpdaterCommand, "check">, string> = {
  install: "установка обновления",
  rollback: "возврат к прошлой версии",
  reboot: "перезагрузка сервера",
};

/** «Проверить обновления»: asks GitHub through the agent; no re-authentication. */
export async function checkUpdatesAction(): Promise<UpdaterActionResult> {
  return send("check", {}, null);
}

/** «Установить vX.Y.Z», after the password and the 2FA code. */
export async function installUpdateAction(
  version: string,
  confirm: { password: string; code: string },
): Promise<UpdaterActionResult> {
  return send("install", { version }, confirm);
}

/** «Вернуть vX.Y.Z», after the password and the 2FA code: only to the version the owner saw and confirmed. */
export async function rollbackUpdateAction(
  version: string,
  confirm: { password: string; code: string },
): Promise<UpdaterActionResult> {
  return send("rollback", { version }, confirm);
}

/** «Перезагрузить сервер»: `now` or an ISO time with offset in the next 24 hours, after the password and 2FA. */
export async function rebootServerAction(
  at: string,
  confirm: { password: string; code: string },
): Promise<UpdaterActionResult> {
  return send("reboot", { at }, confirm);
}
