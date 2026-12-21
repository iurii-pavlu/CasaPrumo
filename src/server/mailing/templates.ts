/**
 * Editing the marketing templates of Рассылки (B-35b, A-31): an active owner
 * or manager adds a PT-BR template, changes one, moves one to the archive or
 * back. The rules of `src/features/mailing/template-rules.ts` are checked
 * again here. The code of a template is fixed once it exists (the send log
 * names chats by it). Chats already prepared keep the text they were
 * prepared with. Each change is journalled with what changed (templates hold
 * no personal data).
 */
import { and, eq, isNull, ne } from "drizzle-orm";
import * as schema from "@/db/schema";
import {
  parseTemplateDraft,
  type TemplateDraft,
  type TemplateValues,
} from "@/features/mailing/template-rules";
import { diffOf } from "@/server/audit/diff";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { assertMailingWorker, MailingError } from "./service";

/**
 * Saving a template with the values it already has: nothing to write and
 * nothing to journal, so the caller leaves `withAudit` with this (it commits
 * nothing without an entry) and answers "no changes".
 */
export class TemplateUnchanged extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`Template ${code} has no changes`);
    this.name = "TemplateUnchanged";
    this.code = code;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SavedTemplate {
  id: string;
  code: string;
  created: boolean;
}

const fields = (v: TemplateValues) => ({
  nameRu: v.nameRu,
  namePt: v.namePt,
  purposeRu: v.purposeRu,
  purposePt: v.purposePt,
  body: v.body,
  promo: v.promo,
  variables: v.variables,
});

/** A marketing template of this id, not deleted, locked. */
async function lockedTemplate(tx: DbExecutor, id: string) {
  if (!UUID.test(id)) throw new MailingError("NOT_FOUND", "No such template");
  const [row] = await tx
    .select()
    .from(schema.messageTemplates)
    .where(
      and(
        eq(schema.messageTemplates.id, id),
        eq(schema.messageTemplates.kind, "marketing"),
        isNull(schema.messageTemplates.deletedAt),
      ),
    )
    .for("update");
  if (!row) throw new MailingError("NOT_FOUND", "No such template");
  return row;
}

/**
 * Adds a template (`id` absent) or changes template `id`. Refused: INVALID
 * (the rules), CODE_TAKEN (another PT-BR template has the code), NOT_FOUND.
 * Saving a template with the values it already has throws
 * {@link TemplateUnchanged}: nothing is written or journalled.
 */
export async function saveTemplate(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  input: { id?: string; draft: TemplateDraft },
  now: Date = new Date(),
): Promise<SavedTemplate> {
  await assertMailingWorker(tx, actorId);
  const parsed = parseTemplateDraft(input.draft);
  if (!parsed.ok)
    throw new MailingError("INVALID", `Template not valid: ${Object.keys(parsed.problems).join(", ")}`);
  const value = parsed.value;

  if (input.id === undefined) {
    const [taken] = await tx
      .select({ id: schema.messageTemplates.id })
      .from(schema.messageTemplates)
      .where(and(eq(schema.messageTemplates.code, value.code), eq(schema.messageTemplates.lang, "pt-BR")));
    if (taken) throw new MailingError("CODE_TAKEN", `Template code ${value.code} is taken`);
    const [row] = await tx
      .insert(schema.messageTemplates)
      .values({
        code: value.code,
        lang: "pt-BR",
        kind: "marketing",
        ...fields(value),
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: schema.messageTemplates.id });
    if (!row) throw new MailingError("CODE_TAKEN", `Template code ${value.code} is taken`);
    audit.record({
      section: "mailing",
      action: "create",
      entityType: "message_template",
      entityId: row.id,
      summaryRu: `Новый шаблон рассылки ${value.code}: «${value.nameRu}»`,
      diff: { after: { code: value.code, ...fields(value) } },
    });
    return { id: row.id, code: value.code, created: true };
  }

  const before = await lockedTemplate(tx, input.id);
  if (value.code !== before.code)
    throw new MailingError("INVALID", "The code of a template cannot change once it exists");
  // Another row with this code would be a second template of the same name.
  const [twin] = await tx
    .select({ id: schema.messageTemplates.id })
    .from(schema.messageTemplates)
    .where(
      and(
        eq(schema.messageTemplates.code, value.code),
        eq(schema.messageTemplates.lang, "pt-BR"),
        ne(schema.messageTemplates.id, before.id),
      ),
    );
  if (twin) throw new MailingError("CODE_TAKEN", `Template code ${value.code} is taken`);
  const next = fields(value);
  const old = {
    nameRu: before.nameRu,
    namePt: before.namePt,
    purposeRu: before.purposeRu,
    purposePt: before.purposePt,
    body: before.body,
    promo: before.promo,
    variables: before.variables,
  };
  const diff = diffOf(old, next);
  if (Object.keys(diff).length === 0) throw new TemplateUnchanged(before.code);
  await tx
    .update(schema.messageTemplates)
    .set({ ...next, updatedAt: now })
    .where(eq(schema.messageTemplates.id, before.id));
  audit.record({
    section: "mailing",
    action: "update",
    entityType: "message_template",
    entityId: before.id,
    summaryRu: `Шаблон рассылки ${before.code} изменён`,
    diff,
  });
  return { id: before.id, code: before.code, created: false };
}

/** Moves template `id` to the archive (`active = false`: it leaves the list and the queue) or back. */
export async function setTemplateActive(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  id: string,
  active: boolean,
  now: Date = new Date(),
): Promise<{ code: string; changed: boolean }> {
  await assertMailingWorker(tx, actorId);
  const before = await lockedTemplate(tx, id);
  const changed = before.active !== active;
  if (changed)
    await tx
      .update(schema.messageTemplates)
      .set({ active, updatedAt: now })
      .where(eq(schema.messageTemplates.id, before.id));
  audit.record({
    section: "mailing",
    action: "update",
    entityType: "message_template",
    entityId: before.id,
    summaryRu: active
      ? `Шаблон рассылки ${before.code} возвращён из архива`
      : `Шаблон рассылки ${before.code} убран в архив`,
    diff: { before: { active: before.active }, after: { active } },
  });
  return { code: before.code, changed };
}
