/**
 * What the card «Видимость в ИИ» on Metrics shows (C-21, docs/BACKEND.md §22.2): the checks made on
 * the phone, and beside them the newest answers of the weekly check (`week_start`, C-25). The two
 * are different measures and are never added up.
 */
import { and, count, desc, eq, gte, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { aiConnections, aiVisibilityRuns as runs, aiVisibilityWeeks as weeks } from "@/db/schema";
import {
  automaticEngines,
  roundOf,
  roundTotals,
  type AiAnswer,
  type AiAutoCheck,
  type AiVisibilityData,
  type AiWeek,
} from "@/lib/ai-visibility";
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

/** The newest week of the automatic check, the one with answers before it, and who is switched on. */
async function loadAutoCheck(db: DbExecutor): Promise<AiAutoCheck> {
  // The row rules give the connections to the owner only; a manager reads none here.
  const on = await db
    .select({ engine: aiConnections.engine })
    .from(aiConnections)
    .where(and(eq(aiConnections.enabled, true), isNotNull(aiConnections.engine)));
  const enabled = automaticEngines.filter((engine) => on.some((row) => row.engine === engine));
  const [newest] = await db.select().from(weeks).orderBy(desc(weeks.weekStart)).limit(1);
  if (!newest) return { on: enabled, week: null, previous: null };

  const { weekStart } = newest;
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
      cited: runs.citedUrls,
    })
    .from(runs)
    .where(and(eq(runs.weekStart, weekStart), isNull(runs.deletedAt)))
    .orderBy(desc(runs.ranAt), desc(runs.id));
  const round = roundOf(
    rows.map(({ ranAt, ...a }) => ({ ...a, checkedAt: ranAt.toISOString(), hasScreenshot: false })),
  );
  const [previous] = await db
    .select({
      weekStart: sql<string>`${runs.weekStart}::text`,
      answers: count(),
      mentions: sql<number>`(count(*) filter (where ${runs.mentioned}))::int`,
    })
    .from(runs)
    .where(and(lt(runs.weekStart, weekStart), isNull(runs.deletedAt)))
    .groupBy(runs.weekStart)
    .orderBy(desc(runs.weekStart))
    .limit(1);
  return {
    on: enabled,
    week: {
      weekStart,
      status: newest.status as AiWeek["status"],
      stopReason: newest.stopReason as AiWeek["stopReason"],
      engines: automaticEngines.flatMap((engine) => {
        const asked = newest.engines.find((e) => e.engine === engine);
        const got = round?.engines.find((e) => e.engine === engine);
        // While the run goes on its row does not name the assistants yet; the answers do.
        if (!asked && !got?.answers) return [];
        return {
          engine,
          mentions: got?.mentions ?? 0,
          answers: got?.answers ?? 0,
          planned: asked?.planned ?? got?.answers ?? 0,
          error: asked?.error ?? null,
        };
      }),
      competitors: round?.competitors ?? [],
      answers: round?.answers ?? [],
    },
    previous: previous ?? null,
  };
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
    auto: await loadAutoCheck(db),
  };
}
