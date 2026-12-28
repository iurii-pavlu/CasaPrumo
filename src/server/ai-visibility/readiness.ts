/**
 * The readiness checklist (C-21, docs/BACKEND.md §22.2): what makes an assistant able to recommend
 * us. The owner marks the items by hand; they are the setting `marketing.ai_readiness`, versioned
 * like every setting. Google reviews are not marked: the panel counts them against the key result
 * bound to `five_star_reviews` (KR S3.1), over the same days as Goals.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { keyResults, objectives, settings, sprints } from "@/db/schema";
import {
  aiReadinessItems,
  emptyReadiness,
  type AiReadiness,
  type AiReadinessItem,
  type AiReadinessMarks,
} from "@/lib/ai-visibility";
import { localDateOf } from "@/lib/dates";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { FIVE_STAR_REVIEWS_METRIC } from "@/server/goals/metric-keys";
import { boundMetricValues } from "@/server/goals/metric-values";
import { settingAt } from "@/server/quotes/rules";
import { AiVisibilityError, assertActor } from "./shared";

export const AI_READINESS_KEY = "marketing.ai_readiness";

const mark = z.iso.date().nullable();
const readinessValue = z
  .object({
    googleBusiness: mark,
    site: mark,
    bingPlaces: mark,
    appleBusiness: mark,
    sameDetails: mark,
  })
  .strict();

const namesRu: Record<AiReadinessItem, string> = {
  googleBusiness: "профиль Google Business подтверждён",
  site: "сайт открыт для ИИ",
  bingPlaces: "Bing Places",
  appleBusiness: "Apple Business Connect",
  sameDetails: "одинаковые название, телефон и часы",
};

export async function loadReadinessMarks(db: DbExecutor, at: Date): Promise<AiReadinessMarks> {
  const value = await settingAt(db, AI_READINESS_KEY, at);
  if (value === undefined) return emptyReadiness;
  const parsed = readinessValue.safeParse(value);
  if (!parsed.success)
    throw new AiVisibilityError("SETTINGS_INVALID", `Setting "${AI_READINESS_KEY}" is not valid`);
  return parsed.data;
}

/**
 * 5★ reviews of the sprint whose key result counts them: the running sprint, else the next one,
 * else the last one that had it.
 */
async function loadReviews(db: DbExecutor, now: Date): Promise<AiReadiness["reviews"]> {
  const found = await db
    .select({ target: keyResults.targetValue, startsOn: sprints.startsOn, endsOn: sprints.endsOn })
    .from(keyResults)
    .innerJoin(objectives, eq(objectives.id, keyResults.objectiveId))
    .innerJoin(sprints, eq(sprints.id, objectives.sprintId))
    .where(
      and(
        eq(keyResults.metricBinding, FIVE_STAR_REVIEWS_METRIC),
        eq(keyResults.isLater, false),
        isNull(keyResults.deletedAt),
        isNull(objectives.deletedAt),
      ),
    )
    .orderBy(sprints.startsOn);
  const today = localDateOf(now);
  const sprint = found.find((s) => s.endsOn >= today) ?? found.at(-1);
  if (!sprint) return { count: 0, target: null };
  const values = await boundMetricValues(db, sprint, now, [FIVE_STAR_REVIEWS_METRIC]);
  return { count: values.get(FIVE_STAR_REVIEWS_METRIC) ?? 0, target: sprint.target };
}

export async function loadReadiness(db: DbExecutor, now: Date): Promise<AiReadiness> {
  return { marks: await loadReadinessMarks(db, now), reviews: await loadReviews(db, now) };
}

/** Marks one item done today, or not done, inside the caller's `withAudit`. The owner only. */
export async function setReadiness(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  item: AiReadinessItem,
  done: boolean,
  at: Date = new Date(),
): Promise<void> {
  // The database checks again that this transaction is the active owner's (migrations 0034, 0035).
  await assertActor(tx, actorId, ["owner"]);
  if (!aiReadinessItems.includes(item)) throw new AiVisibilityError("INVALID", "Unknown checklist item");

  // Two marks at once would take the same next version; the second waits and keeps the first's mark.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cp:settings:ai-readiness'))`);
  const before = await loadReadinessMarks(tx, at);
  if ((before[item] !== null) === done) throw new AiVisibilityError("UNCHANGED", "Already so");
  const after: AiReadinessMarks = { ...before, [item]: done ? localDateOf(at) : null };

  const [row] = await tx
    .select({ max: sql<number>`coalesce(max(${settings.version}), 0)::int` })
    .from(settings)
    .where(eq(settings.key, AI_READINESS_KEY));
  await tx.insert(settings).values({
    key: AI_READINESS_KEY,
    value: after,
    version: (row?.max ?? 0) + 1,
    effectiveFrom: at,
    createdBy: actorId,
  });
  audit.record({
    section: "settings",
    action: "update",
    entityType: "setting",
    entityId: AI_READINESS_KEY,
    summaryRu: `Готовность к ИИ-ассистентам: ${namesRu[item]} — ${done ? "сделано" : "не сделано"}`,
    diff: { before: { [item]: before[item] }, after: { [item]: after[item] } },
  });
}
