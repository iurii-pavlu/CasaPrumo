"use server";

/**
 * AI visibility (C-21, C-25, docs/BACKEND.md §22.2a and §22.2b): the owner's questions, keys and
 * budget (Settings → «Маркетинг»), the readiness checklist and putting a wrong check away (Metrics). The services of
 * `src/server/ai-visibility/` check the person again and write the journal. A check itself is
 * recorded by `POST /api/ai-visibility/checks`, which takes its screenshot.
 */
import { headers } from "next/headers";
import { z } from "zod";
import {
  aiReadinessItems,
  automaticEngines,
  MAX_CAP_USD_CENTS,
  type AiPromptErrors,
  type AiPromptForm,
  type AiReadinessItem,
  type AutomaticEngine,
} from "@/lib/ai-visibility";
import type { ShellPage } from "@/lib/permissions";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import {
  removeEngineKey,
  saveEngineKey,
  setCapUsdCents,
  setEngineEnabled,
} from "@/server/ai-visibility/auto-settings";
import { removeCheck } from "@/server/ai-visibility/checks";
import { addPrompt, addStartingPrompts, setPromptActive, updatePrompt } from "@/server/ai-visibility/prompts";
import { setReadiness } from "@/server/ai-visibility/readiness";
import { AiVisibilityError } from "@/server/ai-visibility/shared";
import { auditContextFromRequest, withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { appDb, dataSource } from "@/server/repositories";
import { readMasterKey, SecretError } from "@/server/secrets";

export type AiActionStatus =
  | "ok"
  | "demo"
  | "forbidden"
  | "stale"
  | "notFound"
  | "invalid"
  /** The server has no `SECRETS_MASTER_KEY`, so it cannot keep a key. */
  | "masterKey"
  | "error";
export interface AiActionResult {
  status: AiActionStatus;
  /** With `invalid`: the wrong fields of a question. */
  errors?: AiPromptErrors;
}

const statusOf: Record<AiVisibilityError["code"], AiActionStatus> = {
  FORBIDDEN: "forbidden",
  INVALID: "invalid",
  NOT_FOUND: "notFound",
  STALE: "stale",
  // A second tap, or another device was first: the screen reloads and shows it.
  UNCHANGED: "ok",
  NOT_EMPTY: "ok",
  SETTINGS_INVALID: "error",
};

async function act(
  module: ShellPage,
  work: (tx: DbExecutor, audit: AuditRecorder, actorId: string) => Promise<unknown>,
): Promise<AiActionResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize(module, "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: "forbidden" };
    throw error;
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return { status: "forbidden" };
  const { personId } = viewer;
  try {
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    await withAudit(await appDb(), context, (tx, audit) => work(tx, audit, personId));
    return { status: "ok" };
  } catch (error) {
    if (error instanceof AiVisibilityError) return { status: statusOf[error.code], errors: error.errors };
    if (error instanceof SecretError) return { status: "masterKey" };
    console.error("[ai-visibility] action failed:", errorLabel(error));
    return { status: "error" };
  }
}

const id = z.string().max(64);
const promptInput = z
  .object({
    text: z.string().max(1000),
    lang: z.string().max(10),
    citySlug: z.string().max(60),
    service: z.string().max(200),
    segment: z.string().max(10),
  })
  .strict();
const promptRef = z.object({ id, version: z.string().max(40) }).strict();

/** Adds a question, or saves the one `existing` names. */
export async function savePromptAction(
  form: AiPromptForm,
  existing: { id: string; version: string } | null,
): Promise<AiActionResult> {
  const input = z.object({ form: promptInput, existing: promptRef.nullable() }).safeParse({ form, existing });
  if (!input.success) return { status: "error" };
  const { form: next, existing: row } = input.data;
  return act("settings", (tx, audit, actorId) =>
    row ? updatePrompt(tx, audit, actorId, row.id, row.version, next) : addPrompt(tx, audit, actorId, next),
  );
}

export async function setPromptActiveAction(
  prompt: { id: string; version: string },
  active: boolean,
): Promise<AiActionResult> {
  const input = z.object({ prompt: promptRef, active: z.boolean() }).safeParse({ prompt, active });
  if (!input.success) return { status: "error" };
  const { prompt: row, active: next } = input.data;
  return act("settings", (tx, audit, actorId) =>
    setPromptActive(tx, audit, actorId, row.id, row.version, next),
  );
}

/** «Загрузить 14 вопросов» on an empty list. */
export async function addStartingPromptsAction(): Promise<AiActionResult> {
  return act("settings", (tx, audit, actorId) => addStartingPrompts(tx, audit, actorId));
}

export async function setReadinessAction(item: AiReadinessItem, done: boolean): Promise<AiActionResult> {
  const input = z.object({ item: z.enum(aiReadinessItems), done: z.boolean() }).safeParse({ item, done });
  if (!input.success) return { status: "error" };
  return act("settings", (tx, audit, actorId) =>
    setReadiness(tx, audit, actorId, input.data.item, input.data.done),
  );
}

export async function removeCheckAction(checkId: string): Promise<AiActionResult> {
  const input = id.safeParse(checkId);
  if (!input.success) return { status: "error" };
  return act("marketing", (tx, audit, actorId) => removeCheck(tx, audit, actorId, input.data));
}

const engine = z.enum(automaticEngines);

/** Saves an assistant's key; nothing of it comes back, and the screen reads its last characters anew. */
export async function saveEngineKeyAction(of: AutomaticEngine, key: string): Promise<AiActionResult> {
  const input = z.object({ of: engine, key: z.string().max(400) }).safeParse({ of, key });
  if (!input.success) return { status: "invalid" };
  return act("settings", (tx, audit, actorId) =>
    saveEngineKey(tx, audit, actorId, input.data.of, input.data.key.trim(), readMasterKey()),
  );
}

export async function removeEngineKeyAction(of: AutomaticEngine): Promise<AiActionResult> {
  const input = engine.safeParse(of);
  if (!input.success) return { status: "error" };
  return act("settings", (tx, audit, actorId) => removeEngineKey(tx, audit, actorId, input.data));
}

export async function setEngineEnabledAction(of: AutomaticEngine, enabled: boolean): Promise<AiActionResult> {
  const input = z.object({ of: engine, enabled: z.boolean() }).safeParse({ of, enabled });
  if (!input.success) return { status: "error" };
  return act("settings", (tx, audit, actorId) =>
    setEngineEnabled(tx, audit, actorId, input.data.of, input.data.enabled),
  );
}

export async function setCapAction(usdCents: number): Promise<AiActionResult> {
  const input = z.int().min(1).max(MAX_CAP_USD_CENTS).safeParse(usdCents);
  if (!input.success) return { status: "invalid" };
  return act("settings", (tx, audit, actorId) => setCapUsdCents(tx, audit, actorId, input.data));
}
