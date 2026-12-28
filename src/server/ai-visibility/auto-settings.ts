/**
 * Settings → «Маркетинг» → the weekly check of AI assistants (C-25, docs/BACKEND.md §22.2b): the
 * owner's keys, which assistants are on, and the week's budget.
 *
 * - A key is write-only: it is stored encrypted, and only its last four characters are read back.
 *   Neither it nor its envelope goes into the journal, an answer of the server or the log.
 * - Saving a key switches nothing on: a check costs money, so that is a tap of its own.
 */
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { aiConnections, aiVisibilityWeeks as weeks, settings } from "@/db/schema";
import {
  automaticEngines,
  DEFAULT_CAP_USD_CENTS,
  formatUsd,
  keyProblem,
  MAX_CAP_USD_CENTS,
  type AiAutoCheckSettings,
  type AutomaticEngine,
} from "@/lib/ai-visibility";
import { API_KEY_PURPOSE } from "@/server/ai-engines/connections";
import { enginePresets } from "@/server/ai-engines/presets";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { settingAt } from "@/server/quotes/rules";
import { encryptSecret, maskedSecret, secretLast4 } from "@/server/secrets";
import { engineNames } from "./checks";
import { AiVisibilityError, assertActor } from "./shared";
import { AI_CHECK_CAP_KEY, MICROS_PER_CENT } from "./weekly-rules";

const capUsdCents = z.int().min(1).max(MAX_CAP_USD_CENTS);

/** The stored budget; the default while there is none, null when it cannot be read. */
async function storedCap(db: DbExecutor, now: Date): Promise<number | null> {
  const stored = await settingAt(db, AI_CHECK_CAP_KEY, now);
  return stored === undefined ? DEFAULT_CAP_USD_CENTS : (capUsdCents.safeParse(stored).data ?? null);
}

/** The budget of one week. A stored one that cannot be read is no budget: nothing is spent on a guess. */
export async function loadCapUsdCents(db: DbExecutor, now: Date): Promise<number> {
  const cents = await storedCap(db, now);
  if (cents === null)
    throw new AiVisibilityError("SETTINGS_INVALID", `Setting "${AI_CHECK_CAP_KEY}" is not valid`);
  return cents;
}

/** What the card shows. Under the owner's row scope: the database gives the connections to nobody else. */
export async function loadAutoCheckSettings(
  db: DbExecutor,
  now: Date = new Date(),
): Promise<AiAutoCheckSettings> {
  // Never `key_enc`: what is not read cannot leak.
  const rows = await db
    .select({
      engine: aiConnections.engine,
      model: aiConnections.model,
      keyLast4: aiConnections.keyLast4,
      enabled: aiConnections.enabled,
      inputCentsPerMtok: aiConnections.inputCentsPerMtok,
      outputCentsPerMtok: aiConnections.outputCentsPerMtok,
      searchCentsPerK: aiConnections.searchCentsPerK,
    })
    .from(aiConnections)
    .where(isNotNull(aiConnections.engine));
  const [last] = await db
    .select({ weekStart: weeks.weekStart, cost: weeks.costUsdMicros })
    .from(weeks)
    .orderBy(desc(weeks.weekStart))
    .limit(1);
  return {
    engines: enginePresets.map(({ engine, ...preset }) => {
      const row = rows.find((r) => r.engine === engine);
      const from = row ?? { ...preset, keyLast4: null, enabled: false };
      return {
        engine,
        model: from.model,
        keyLast4: from.keyLast4,
        enabled: from.enabled,
        inputCentsPerMtok: from.inputCentsPerMtok,
        outputCentsPerMtok: from.outputCentsPerMtok,
        searchCentsPerK: from.searchCentsPerK,
      };
    }),
    // One that cannot be read shows as empty, so the owner can put it right.
    capUsdCents: await storedCap(db, now),
    lastWeek: last
      ? { weekStart: last.weekStart, costUsdCents: Math.ceil(last.cost / MICROS_PER_CENT) }
      : null,
  };
}

/** The assistant's row, locked; changes to one assistant wait for each other, its first key included. */
async function lockedConnection(tx: DbExecutor, engine: AutomaticEngine) {
  if (!automaticEngines.includes(engine))
    throw new AiVisibilityError("INVALID", "Not an automatic assistant");
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cp:ai-connections'))`);
  const [row] = await tx
    .select({ id: aiConnections.id, enabled: aiConnections.enabled, keyLast4: aiConnections.keyLast4 })
    .from(aiConnections)
    .where(eq(aiConnections.engine, engine))
    .for("update");
  return row;
}

/**
 * Saves the owner's key, or replaces it. The model and prices are taken from the panel's list of
 * today; a new assistant stays off until it is switched on.
 */
export async function saveEngineKey(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  engine: AutomaticEngine,
  key: string,
  masterKey: Buffer,
): Promise<void> {
  await assertActor(tx, actorId, ["owner"]);
  const before = await lockedConnection(tx, engine);
  if (keyProblem(engine, key) !== null) throw new AiVisibilityError("INVALID", "This cannot be the key");
  const preset = enginePresets.find((p) => p.engine === engine)!;
  const keyLast4 = secretLast4(key);
  const values = {
    ...preset,
    keyEnc: encryptSecret(key, API_KEY_PURPOSE, masterKey),
    keyLast4,
    updatedBy: actorId,
  };
  if (before) await tx.update(aiConnections).set(values).where(eq(aiConnections.id, before.id));
  else await tx.insert(aiConnections).values(values);
  audit.record({
    section: "settings",
    action: before ? "update" : "create",
    entityType: "ai_connection",
    entityId: engine,
    summaryRu: `${before?.keyLast4 ? "Заменён" : "Сохранён"} ключ ${engineNames[engine]} для автопроверки (${maskedSecret(keyLast4)})`,
    diff: { after: { engine, model: preset.model, enabled: before?.enabled ?? false } },
  });
}

/** Forgets the key and switches the assistant off; the answers it gave stay. */
export async function removeEngineKey(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  engine: AutomaticEngine,
): Promise<void> {
  await assertActor(tx, actorId, ["owner"]);
  const before = await lockedConnection(tx, engine);
  if (!before?.keyLast4) throw new AiVisibilityError("UNCHANGED", "No key is saved");
  await tx
    .update(aiConnections)
    .set({ keyEnc: null, keyLast4: null, enabled: false, updatedBy: actorId })
    .where(eq(aiConnections.id, before.id));
  audit.record({
    section: "settings",
    action: "delete",
    entityType: "ai_connection",
    entityId: engine,
    summaryRu: `Удалён ключ ${engineNames[engine]} (${maskedSecret(before.keyLast4)}), автопроверка его не спрашивает`,
    diff: { before: { enabled: before.enabled }, after: { enabled: false } },
  });
}

/** Switches an assistant with a key on or off. */
export async function setEngineEnabled(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  engine: AutomaticEngine,
  enabled: boolean,
): Promise<void> {
  await assertActor(tx, actorId, ["owner"]);
  const before = await lockedConnection(tx, engine);
  if ((before?.enabled ?? false) === enabled) throw new AiVisibilityError("UNCHANGED", "Already so");
  if (!before?.keyLast4) throw new AiVisibilityError("INVALID", "An assistant without a key stays off");
  await tx
    .update(aiConnections)
    .set({ enabled, updatedBy: actorId })
    .where(and(eq(aiConnections.id, before.id), isNotNull(aiConnections.keyEnc)));
  audit.record({
    section: "settings",
    action: "update",
    entityType: "ai_connection",
    entityId: engine,
    summaryRu: `Автопроверка ${engineNames[engine]} ${enabled ? "включена" : "выключена"}`,
    diff: { before: { enabled: before.enabled }, after: { enabled } },
  });
}

/** Sets the week's budget; a week that is still incomplete goes on under the new one. */
export async function setCapUsdCents(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  cents: number,
  at: Date = new Date(),
): Promise<void> {
  await assertActor(tx, actorId, ["owner"]);
  const parsed = capUsdCents.safeParse(cents);
  if (!parsed.success) throw new AiVisibilityError("INVALID", "The budget is out of range");
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cp:settings:ai-check-cap'))`);
  const before = await storedCap(tx, at);
  if (before === parsed.data) throw new AiVisibilityError("UNCHANGED", "Already so");
  const [row] = await tx
    .select({ max: sql<number>`coalesce(max(${settings.version}), 0)::int` })
    .from(settings)
    .where(eq(settings.key, AI_CHECK_CAP_KEY));
  await tx.insert(settings).values({
    key: AI_CHECK_CAP_KEY,
    value: parsed.data,
    version: (row?.max ?? 0) + 1,
    effectiveFrom: at,
    createdBy: actorId,
  });
  audit.record({
    section: "settings",
    action: "update",
    entityType: "setting",
    entityId: AI_CHECK_CAP_KEY,
    summaryRu: `Лимит автопроверки ИИ-ассистентов на неделю: ${before === null ? "не читался" : formatUsd(before)} → ${formatUsd(parsed.data)}`,
    diff: { before: { usdCents: before }, after: { usdCents: parsed.data } },
  });
}
