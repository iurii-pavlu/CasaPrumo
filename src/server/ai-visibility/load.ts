/**
 * What the card «Видимость в ИИ» on Metrics shows (C-21, docs/BACKEND.md §22.2): the checks made on
 * the phone. The weekly check's answers (`week_start`, C-25) are another measure and stay out.
 */
import { and, desc, gte, isNull, lt } from "drizzle-orm";
import { aiVisibilityRuns as runs } from "@/db/schema";
import { roundOf, roundTotals, type AiAnswer, type AiVisibilityData } from "@/lib/ai-visibility";
import { localDateOf } from "@/lib/dates";
import type { DbExecutor } from "@/server/audit/types";
import { hasScreenshot } from "./checks";
import { loadPrompts } from "./prompts";
import { loadReadiness } from "./readiness";

/** The first moment of an instant's São Paulo month (UTC−3, no daylight saving since 2019). */
const monthStart = (at: Date) => new Date(`${localDateOf(at).slice(0, 7)}-01T00:00:00-03:00`);

const byPhone = and(isNull(runs.weekStart), isNull(runs.deletedAt));

/** The answers of the newest month with a check before `before`, newest first. */
async function lastMonth(db: DbExecutor, before: Date): Promise<{ from: Date; answers: AiAnswer[] } | null> {
  const [newest] = await db
    .select({ ranAt: runs.ranAt })
    .from(runs)
    .where(and(byPhone, lt(runs.ranAt, before)))
    .orderBy(desc(runs.ranAt))
    .limit(1);
  if (!newest) return null;
  const from = monthStart(newest.ranAt);
  const rows = await db
    .select({
      id: runs.id,
      promptId: runs.promptId,
      engine: runs.engine,
      question: runs.question,
      mentioned: runs.mentioned,
      position: runs.position,
      competitors: runs.competitors,
      excerpt: runs.excerpt,
      ranAt: runs.ranAt,
      hasScreenshot: hasScreenshot(db).mapWith(Boolean),
    })
    .from(runs)
    .where(and(byPhone, gte(runs.ranAt, from), lt(runs.ranAt, before)))
    .orderBy(desc(runs.ranAt), desc(runs.id));
  return { from, answers: rows.map(({ ranAt, ...a }) => ({ ...a, checkedAt: ranAt.toISOString() })) };
}

export async function loadAiVisibility(db: DbExecutor, now: Date = new Date()): Promise<AiVisibilityData> {
  // A moment past now, so a check recorded this very instant counts.
  const month = await lastMonth(db, new Date(now.getTime() + 1000));
  const earlier = month && (await lastMonth(db, month.from));
  const previous = earlier && roundOf(earlier.answers);
  return {
    onServer: true,
    today: localDateOf(now),
    prompts: (await loadPrompts(db)).filter((p) => p.active),
    round: month && roundOf(month.answers),
    previous: previous && { lastCheckedAt: previous.lastCheckedAt, ...roundTotals(previous) },
    readiness: await loadReadiness(db, now),
  };
}
