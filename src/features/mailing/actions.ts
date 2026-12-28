"use server";

/**
 * Mailing queue on the server (B-35a): «Подготовить чаты», «Открыть чат» and
 * «Отправил» are saved with the database (`src/server/mailing/service.ts`,
 * Mailing edit); in the demo the actions answer "demo" and the screen keeps
 * the queue on this page. The screen sends client ids only: the server picks
 * the consented ones again (invariant 5) and keeps the phones and the links.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import {
  MailingError,
  markMailingSent,
  MAX_BATCH,
  openMailingChat,
  prepareMailing,
  type MailingErrorCode,
} from "@/server/mailing/service";
import { saveTemplate, setTemplateActive, TemplateUnchanged } from "@/server/mailing/templates";
import { appDb, dataSource } from "@/server/repositories";
import type { MailingTemplate } from "@/demo/mailing";
import type { QueueItem } from "./logic";
import { parseTemplateDraft, type TemplateDraft } from "./template-rules";

type Common = { status: "demo" | "signed_out" | "forbidden" | "error" };
type Refused = { status: Exclude<Lowercase<MailingErrorCode>, "forbidden"> };

export type PrepareMailingResult =
  { status: "ok"; queue: QueueItem[]; skippedNoConsent: number; skippedRecent: number } | Refused | Common;

export type OpenMailingChatResult = { status: "ok"; waLink: string } | Refused | Common;

export type MarkMailingSentResult = { status: "ok" } | Refused | Common;

type Viewer = NonNullable<Awaited<ReturnType<typeof authorize>>>;

async function viewerFor(): Promise<{ viewer: Viewer } | { status: "signed_out" | "forbidden" }> {
  try {
    const viewer = await authorize("mailing", "edit");
    // Without the real sign-in nobody can be named in the journal, so nothing is saved.
    return viewer ? { viewer } : { status: "signed_out" };
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
}

function refusal(error: unknown, what: string): Refused | Common {
  if (error instanceof MailingError) {
    if (error.code === "FORBIDDEN") return { status: "forbidden" };
    return { status: error.code.toLowerCase() as Refused["status"] };
  }
  console.error(`[mailing] ${what} failed:`, errorLabel(error));
  return { status: "error" };
}

async function run<T>(
  what: string,
  work: (viewer: Viewer) => Promise<T>,
): Promise<{ ok: T } | Refused | Common> {
  if (dataSource() !== "db") return { status: "demo" };
  const access = await viewerFor();
  if (!("viewer" in access)) return access;
  try {
    return { ok: await work(access.viewer) };
  } catch (error) {
    return refusal(error, what);
  }
}

const prepareInput = z.object({
  templateCode: z.string().regex(/^[A-Z0-9_]{2,20}$/),
  clientIds: z.array(z.string().max(64)).max(MAX_BATCH),
});

/** «Подготовить чаты» for the clients of the segment with template `templateCode`. */
export async function prepareMailingAction(
  templateCode: string,
  clientIds: readonly string[],
): Promise<PrepareMailingResult> {
  const input = prepareInput.safeParse({ templateCode, clientIds });
  if (!input.success)
    return Array.isArray(clientIds) && clientIds.length > MAX_BATCH
      ? { status: "too_many" }
      : { status: "error" };
  const result = await run("prepare", async (viewer) => {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    return withAudit(db, context, (tx, audit) => prepareMailing(tx, audit, viewer.personId, input.data));
  });
  if (!("ok" in result)) return result;
  const batch = result.ok;
  return {
    status: "ok",
    queue: batch.chats.map((c) => ({
      messageId: c.messageId,
      clientId: c.clientId,
      firstName: c.firstName,
      phoneMasked: c.phoneMasked,
      templateCode: c.templateCode,
      text: c.text,
      status: c.status,
    })),
    skippedNoConsent: batch.skippedNoConsent,
    skippedRecent: batch.skippedRecent,
  };
}

const messageId = z.string().max(64);

/** «Открыть чат»: the wa.me link to the client's current phone; the chat counts as opened. */
export async function openMailingChatAction(id: string): Promise<OpenMailingChatResult> {
  const parsed = messageId.safeParse(id);
  if (!parsed.success) return { status: "error" };
  const result = await run("open", async (viewer) => {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    return withAudit(db, context, (tx, audit) => openMailingChat(tx, audit, viewer.personId, parsed.data));
  });
  return "ok" in result ? { status: "ok", waLink: result.ok.waLink } : result;
}

/** «Отправил»: the person sent the opened chat in WhatsApp. */
export async function markMailingSentAction(id: string): Promise<MarkMailingSentResult> {
  const parsed = messageId.safeParse(id);
  if (!parsed.success) return { status: "error" };
  const result = await run("mark", async (viewer) => {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    return withAudit(db, context, (tx, audit) => markMailingSent(tx, audit, viewer.personId, parsed.data));
  });
  return "ok" in result ? { status: "ok" } : result;
}

const draftInput = z.object({
  code: z.string().max(40),
  nameRu: z.string().max(200),
  namePt: z.string().max(200),
  purposeRu: z.string().max(400),
  purposePt: z.string().max(400),
  body: z.string().max(4000),
  promo: z.string().max(400),
});

export type SaveTemplateResult =
  | { status: "ok"; template: MailingTemplate; created: boolean }
  /** The template already had these values: nothing saved, nothing journalled. */
  | { status: "unchanged" }
  | Refused
  | Common;

/** «Сохранить» in the template window (B-35b): a new template without `id`, or a change of `id`. */
export async function saveTemplateAction(
  id: string | null,
  draft: TemplateDraft,
): Promise<SaveTemplateResult> {
  const parsedDraft = draftInput.safeParse(draft);
  const parsedId = z.string().max(64).nullable().safeParse(id);
  if (!parsedDraft.success || !parsedId.success) return { status: "invalid" };
  const result = await run("save template", async (viewer) => {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    try {
      return await withAudit(db, context, (tx, audit) =>
        saveTemplate(tx, audit, viewer.personId, {
          ...(parsedId.data !== null && { id: parsedId.data }),
          draft: parsedDraft.data,
        }),
      );
    } catch (error) {
      if (error instanceof TemplateUnchanged) return "unchanged" as const;
      throw error;
    }
  });
  if (!("ok" in result)) return result;
  if (result.ok === "unchanged") return { status: "unchanged" };
  const saved = result.ok;
  // The values as the server cleaned them (the same rules).
  const rules = parseTemplateDraft(parsedDraft.data);
  if (!rules.ok) return { status: "invalid" };
  const v = rules.value;
  return {
    status: "ok",
    created: saved.created,
    template: {
      id: saved.id,
      code: saved.code,
      name: { ru: v.nameRu, "pt-BR": v.namePt },
      purpose: { ru: v.purposeRu ?? "", "pt-BR": v.purposePt ?? "" },
      body: v.body,
      ...(v.promo !== null && { promo: v.promo }),
    },
  };
}

export type TemplateArchiveResult = { status: "ok" } | Refused | Common;

/** «В архив» (`active` false) or «Вернуть» (`active` true) on template `id` (B-35b). */
export async function setTemplateActiveAction(id: string, active: boolean): Promise<TemplateArchiveResult> {
  const parsed = z.object({ id: z.string().max(64), active: z.boolean() }).safeParse({ id, active });
  if (!parsed.success) return { status: "error" };
  const result = await run("archive template", async (viewer) => {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    return withAudit(db, context, (tx, audit) =>
      setTemplateActive(tx, audit, viewer.personId, parsed.data.id, parsed.data.active),
    );
  });
  return "ok" in result ? { status: "ok" } : result;
}
