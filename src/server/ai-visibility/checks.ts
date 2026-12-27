/**
 * The manual check of AI assistants (C-21, docs/BACKEND.md §22.1): a person asks one of the
 * questions on the phone and records what the assistant answered, with a screenshot if they like.
 *
 * - The owner or a manager records and puts away; a record is never edited (migration 0042).
 * - The screenshot is made safe first (`prepareImage`: WebP, ≤ 2000 px, no EXIF or GPS). It is
 *   written to the bucket before its row, so a failed transaction can leave an unused object but
 *   never a row pointing at nothing.
 * - The excerpt never goes into the journal: it is somebody else's text.
 */
import { and, desc, eq, exists, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { aiVisibilityPrompts as prompts, aiVisibilityRuns as runs, files } from "@/db/schema";
import type { Role } from "@/demo/types";
import { parseCheckForm, type AiCheckForm, type AiEngine } from "@/lib/ai-visibility";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import type { FileStorage } from "@/server/files";
import type { PreparedImage } from "@/server/files/images";
import { AiVisibilityError, assertActor, isUuid } from "./shared";

/** `files.entity_type` of a check's screenshot. */
export const AI_RUN_ENTITY = "ai_visibility_run";

export const engineNames: Record<AiEngine, string> = {
  chatgpt: "ChatGPT",
  gemini: "Gemini",
  perplexity: "Perplexity",
  claude: "Claude",
};

/** Records one answer inside the caller's `withAudit`; returns its id. */
export async function recordCheck(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  form: AiCheckForm,
  screenshot: { storage: FileStorage; image: PreparedImage } | null = null,
  at: Date = new Date(),
): Promise<string> {
  await assertActor(tx, actorId, ["owner", "manager"]);
  const parsed = parseCheckForm(form);
  if (!parsed.ok) throw new AiVisibilityError("INVALID", "The check does not parse", parsed.errors);
  const { promptId, engine, mentioned, position, competitors, excerpt } = parsed.value;

  const [prompt] = isUuid(promptId)
    ? await tx
        .select({ text: prompts.text })
        .from(prompts)
        .where(and(eq(prompts.id, promptId), eq(prompts.active, true)))
    : [];
  if (!prompt) throw new AiVisibilityError("INVALID", "No such active question", { promptId: "invalid" });

  const [run] = await tx
    .insert(runs)
    .values({
      promptId,
      question: prompt.text,
      engine,
      ranAt: at,
      mentioned,
      position,
      competitors,
      excerpt,
      checkedBy: actorId,
    })
    .returning({ id: runs.id });
  const id = run!.id;

  if (screenshot) {
    const { storage, image } = screenshot;
    const fileId = randomUUID();
    const s3Key = `ai-visibility/${id}/${fileId}.webp`;
    await storage.put(s3Key, image.bytes, image.mime);
    await tx.insert(files).values({
      id: fileId,
      s3Key,
      mime: image.mime,
      sizeBytes: image.bytes.byteLength,
      entityType: AI_RUN_ENTITY,
      entityId: id,
      exifStripped: true,
      uploadedBy: actorId,
      createdAt: at,
    });
  }

  const place = position === null ? "" : `, место ${position}`;
  audit.record({
    section: "marketing",
    action: "create",
    entityType: AI_RUN_ENTITY,
    entityId: id,
    summaryRu: `Проверка ${engineNames[engine]}, «${prompt.text}»: ${mentioned ? `называет Casa Prumo${place}` : "Casa Prumo не называет"}`,
    diff: { after: { engine, mentioned, position, competitors, screenshot: screenshot !== null } },
  });
  return id;
}

/** Puts a wrong record away, with its screenshot; it leaves the figures and stays in the journal. */
export async function removeCheck(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  id: string,
  at: Date = new Date(),
): Promise<void> {
  await assertActor(tx, actorId, ["owner", "manager"]);
  const [run] = isUuid(id)
    ? await tx
        .update(runs)
        .set({ deletedAt: at })
        .where(and(eq(runs.id, id), isNull(runs.deletedAt)))
        .returning()
    : [];
  if (!run) throw new AiVisibilityError("NOT_FOUND", "No such check");
  await tx
    .update(files)
    .set({ deletedAt: at })
    .where(and(eq(files.entityType, AI_RUN_ENTITY), eq(files.entityId, id), isNull(files.deletedAt)));
  audit.record({
    section: "marketing",
    action: "delete",
    entityType: AI_RUN_ENTITY,
    entityId: id,
    summaryRu: `Удалена запись проверки ${engineNames[run.engine]}, «${run.question}»`,
    diff: {
      before: {
        engine: run.engine,
        mentioned: run.mentioned,
        position: run.position,
        competitors: run.competitors,
        ranAt: run.ranAt.toISOString(),
      },
    },
  });
}

/** Whether a check has a screenshot, as a column of a select over `runs`. */
export const hasScreenshot = (db: DbExecutor) =>
  exists(
    db
      .select({ id: files.id })
      .from(files)
      .where(and(eq(files.entityType, AI_RUN_ENTITY), eq(files.entityId, runs.id), isNull(files.deletedAt))),
  );

/** A check's screenshot, or null when the reader may not see the check (row rules) or it has none. */
export async function openScreenshot(
  db: DbExecutor,
  storage: FileStorage,
  reader: { role: Role; personId: string },
  id: string,
): Promise<{ bytes: Uint8Array; mime: string } | null> {
  if (!isUuid(id)) return null;
  const file = await withRowScope(db, rowScopeOf(reader), async (tx) => {
    const [row] = await tx
      .select({ s3Key: files.s3Key, mime: files.mime })
      .from(runs)
      .innerJoin(files, and(eq(files.entityType, AI_RUN_ENTITY), eq(files.entityId, runs.id)))
      .where(and(eq(runs.id, id), isNull(runs.deletedAt), isNull(files.deletedAt)))
      .orderBy(desc(files.createdAt))
      .limit(1);
    return row ?? null;
  });
  if (!file) return null;
  const bytes = await storage.get(file.s3Key);
  return bytes ? { bytes, mime: file.mime } : null;
}
