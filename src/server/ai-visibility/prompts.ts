/**
 * The questions asked to AI assistants (C-21, docs/BACKEND.md §22.1), the owner's: Settings →
 * «Маркетинг». A question is added, reworded or switched off, never deleted (migration 0053), and
 * every change has its journal entry in the same transaction (invariant 7).
 */
import { asc, eq, sql } from "drizzle-orm";
import { aiVisibilityPrompts as prompts, cities } from "@/db/schema";
import { parsePromptForm, type AiPrompt, type AiPromptForm, type AiPromptValue } from "@/lib/ai-visibility";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { AiVisibilityError, assertActor, isUuid } from "./shared";
import { startingPrompts } from "./starting-prompts";

/** Every question in the list's order, the switched-off ones included. */
export async function loadPrompts(db: DbExecutor): Promise<AiPrompt[]> {
  const rows = await db
    .select({ prompt: prompts, citySlug: cities.slug })
    .from(prompts)
    .leftJoin(cities, eq(cities.id, prompts.cityId))
    .orderBy(asc(prompts.position), asc(prompts.id));
  return rows.map(({ prompt: p, citySlug }) => ({
    id: p.id,
    text: p.text,
    lang: p.lang,
    citySlug,
    service: p.service,
    segment: p.segment,
    active: p.active,
    version: p.updatedAt.toISOString(),
  }));
}

async function cityIdOf(tx: DbExecutor, slug: string | null): Promise<string | null> {
  if (slug === null) return null;
  const [city] = await tx.select({ id: cities.id }).from(cities).where(eq(cities.slug, slug));
  if (!city) throw new AiVisibilityError("INVALID", "Unknown city", { citySlug: "invalid" });
  return city.id;
}

function parsed(form: AiPromptForm): AiPromptValue {
  const result = parsePromptForm(form);
  if (!result.ok) throw new AiVisibilityError("INVALID", "The question does not parse", result.errors);
  return result.value;
}

/** The place after the last question. Two adds at once wait for each other. */
async function nextPosition(tx: DbExecutor): Promise<number> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cp:ai-visibility:prompts'))`);
  const [row] = await tx
    .select({ next: sql<number>`(coalesce(max(${prompts.position}), 0) + 1)::int` })
    .from(prompts);
  return row!.next;
}

/** The row to change, locked; refused when the screen showed an older one. */
async function lockedPrompt(tx: DbExecutor, id: string, version: string) {
  const [row] = isUuid(id) ? await tx.select().from(prompts).where(eq(prompts.id, id)).for("update") : [];
  if (!row) throw new AiVisibilityError("NOT_FOUND", "No such question");
  if (row.updatedAt.toISOString() !== version)
    throw new AiVisibilityError("STALE", "The question changed since the screen was opened");
  return row;
}

export async function addPrompt(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  form: AiPromptForm,
): Promise<string> {
  await assertActor(tx, actorId, ["owner"]);
  const { citySlug, ...value } = parsed(form);
  const [row] = await tx
    .insert(prompts)
    .values({ ...value, cityId: await cityIdOf(tx, citySlug), position: await nextPosition(tx) })
    .returning({ id: prompts.id });
  audit.record({
    section: "settings",
    action: "create",
    entityType: "ai_visibility_prompt",
    entityId: row!.id,
    summaryRu: `Новый вопрос для ИИ-ассистентов: «${value.text}»`,
    diff: { after: { ...value, citySlug } },
  });
  return row!.id;
}

export async function updatePrompt(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  id: string,
  version: string,
  form: AiPromptForm,
): Promise<void> {
  await assertActor(tx, actorId, ["owner"]);
  const { citySlug, ...value } = parsed(form);
  const before = await lockedPrompt(tx, id, version);
  const next = { ...value, cityId: await cityIdOf(tx, citySlug) };
  const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== before[k]);
  if (changed.length === 0) throw new AiVisibilityError("UNCHANGED", "Nothing changed");
  await tx.update(prompts).set(next).where(eq(prompts.id, id));
  const pick = (row: typeof next) => Object.fromEntries(changed.map((k) => [k, row[k]]));
  audit.record({
    section: "settings",
    action: "update",
    entityType: "ai_visibility_prompt",
    entityId: id,
    summaryRu: changed.includes("text")
      ? `Вопрос для ИИ-ассистентов изменён: «${before.text}» → «${value.text}»`
      : `Вопрос для ИИ-ассистентов изменён: «${value.text}»`,
    diff: { before: pick(before), after: pick(next) },
  });
}

/** Switches a question off (it is no longer asked) or on again. */
export async function setPromptActive(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  id: string,
  version: string,
  active: boolean,
): Promise<void> {
  await assertActor(tx, actorId, ["owner"]);
  const before = await lockedPrompt(tx, id, version);
  if (before.active === active) throw new AiVisibilityError("UNCHANGED", "Already so");
  await tx.update(prompts).set({ active }).where(eq(prompts.id, id));
  audit.record({
    section: "settings",
    action: "update",
    entityType: "ai_visibility_prompt",
    entityId: id,
    summaryRu: `Вопрос для ИИ-ассистентов ${active ? "включён" : "выключен"}: «${before.text}»`,
    diff: { before: { active: before.active }, after: { active } },
  });
}

/**
 * Loads the 14 starting questions into a panel that has none; returns how many. A question about a
 * city the panel does not have is kept without a city.
 */
export async function addStartingPrompts(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
): Promise<number> {
  await assertActor(tx, actorId, ["owner"]);
  if ((await nextPosition(tx)) > 1) throw new AiVisibilityError("NOT_EMPTY", "There are questions already");
  const cityRows = await tx.select({ id: cities.id, slug: cities.slug }).from(cities);
  const cityIds = new Map(cityRows.map((c) => [c.slug, c.id]));
  await tx.insert(prompts).values(
    startingPrompts.map(({ citySlug, ...value }, i) => ({
      ...value,
      cityId: cityIds.get(citySlug ?? "") ?? null,
      position: i + 1,
    })),
  );
  audit.record({
    section: "settings",
    action: "create",
    entityType: "ai_visibility_prompt",
    summaryRu: `Загружен начальный список вопросов для ИИ-ассистентов: ${startingPrompts.length}`,
    diff: { after: { questions: startingPrompts.map((p) => p.text) } },
  });
  return startingPrompts.length;
}
