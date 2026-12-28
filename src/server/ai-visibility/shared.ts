/** What the AI visibility services share (C-21): the refusal and the check of the person. */
import { eq } from "drizzle-orm";
import { users } from "@/db/schema";
import type { AiCheckErrors, AiPromptErrors } from "@/lib/ai-visibility";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";

export type AiVisibilityErrorCode =
  "FORBIDDEN" | "INVALID" | "NOT_FOUND" | "STALE" | "UNCHANGED" | "NOT_EMPTY" | "SETTINGS_INVALID";

/** The change is refused; nothing was written. */
export class AiVisibilityError extends Error {
  readonly code: AiVisibilityErrorCode;
  readonly errors: AiPromptErrors & AiCheckErrors;
  // No parameter properties: plain Node strips types but does not transform them.
  constructor(code: AiVisibilityErrorCode, message: string, errors: AiPromptErrors & AiCheckErrors = {}) {
    super(message);
    this.name = "AiVisibilityError";
    this.code = code;
    this.errors = errors;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (id: string) => UUID.test(id);

/** An active person of one of `roles`; their row scope is set for the rest of the transaction. */
export async function assertActor(
  tx: DbExecutor,
  actorId: string,
  roles: readonly ("owner" | "manager")[],
): Promise<void> {
  const [actor] = isUuid(actorId)
    ? await tx.select({ role: users.role, status: users.status }).from(users).where(eq(users.id, actorId))
    : [];
  const role = roles.find((r) => r === actor?.role);
  if (!role || actor.status !== "active")
    throw new AiVisibilityError("FORBIDDEN", `Only an active ${roles.join(" or ")} may do this`);
  await setRowScope(tx, rowScopeOf({ role, personId: actorId }));
}
