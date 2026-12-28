/**
 * The weekly check of AI assistants (C-25, docs/BACKEND.md §22.1), called by the job
 * `ai_visibility_check`: every active question to every connected assistant, one call at a time.
 *
 * - **The budget** is the week's, not the run's. Before a call its highest expected price is added
 *   to the week's cost by one statement that refuses to pass the cap; after it the real price takes
 *   its place. A crash in between leaves the higher sum, so a restart can never spend it again. A
 *   call that cost more than expected stops the run: the guess it relied on was wrong.
 * - **Once a week:** an answer is saved at once, and a repeated run asks only what is missing. The
 *   database refuses a second answer to the same question from the same assistant in a week.
 * - **What leaves the panel** is the question and its city. A question that looks as if it held
 *   somebody's phone, e-mail or document is not sent.
 * - **What is kept** is a short excerpt, the companies, the cited addresses and the counts; the
 *   whole answer, keys and providers' error texts are not stored or logged.
 */
import { and, asc, desc, eq, isNotNull, isNull, lt, max, or, sql } from "drizzle-orm";
import { z } from "zod";
import * as schema from "@/db/schema";
import type { AiWeekEngine } from "@/db/schema";
import { looksPersonal } from "@/lib/ai-visibility";
import { setRowScope, systemScope } from "@/server/access/rows";
import { connectedAssistants } from "@/server/ai-engines/connections";
import { AiEngineError, type AiEngineErrorCode } from "@/server/ai-engines/errors";
import type { AiAssistant, AiReply } from "@/server/ai-engines/types";
import { recordAuditEvent, systemContext, type DbExecutor } from "@/server/audit";
import { cutText } from "@/server/audit/mask";
import { queueNotification } from "@/server/notifications/outbox";
import { settingAt } from "@/server/quotes/rules";
import { loadCompanyLegal } from "@/server/settings/legal";
import { engineNames } from "./checks";
import { readAnswer, type OurMarks } from "./read-answer";
import {
  AI_CHECK_CAP_KEY,
  aiAlertTexts,
  askedKey,
  DEFAULT_CAP_USD_CENTS,
  MICROS_PER_CENT,
  questionsToAsk,
  weekAlerts,
  weekStartOf,
  type WeekFigures,
} from "./weekly-rules";

const weeks = schema.aiVisibilityWeeks;
const runs = schema.aiVisibilityRuns;

/** An assistant failing this many times in a row is not asked again in this run. */
const MAX_FAILURES_IN_ROW = 2;

export const capUsdCents = z.int().min(1).max(10_000);

export interface WeeklyCheckResult {
  weekStart: string;
  status: "complete" | "incomplete";
  stopReason: "cost_cap" | "cost_unexpected" | null;
  /** Answers got by this run. */
  answered: number;
  engines: AiWeekEngine[];
  /** Questions not sent because they look as if they held personal data. */
  held: number;
  costUsdMicros: number;
  /** Assistants given up on in this run: a later attempt may do better. */
  gaveUp: number;
}

/** A transaction of the server's own. */
const inSystem = <T>(db: DbExecutor, work: (tx: DbExecutor) => Promise<T>) =>
  db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    return work(tx);
  });

async function loadCapMicros(tx: DbExecutor, now: Date): Promise<number> {
  const stored = await settingAt(tx, AI_CHECK_CAP_KEY, now);
  if (stored === undefined) return DEFAULT_CAP_USD_CENTS * MICROS_PER_CENT;
  const parsed = capUsdCents.safeParse(stored);
  // A budget that cannot be read is no budget: nothing is spent on a guess.
  if (!parsed.success) throw new Error(`Setting "${AI_CHECK_CAP_KEY}" is not valid`);
  return parsed.data * MICROS_PER_CENT;
}

interface Plan {
  assistants: AiAssistant[];
  prompts: { id: string; text: string; city: string | null }[];
  asked: Set<string>;
  held: number;
  ours: OurMarks;
  /** The dearest answer each assistant has given so far. */
  dearest: Map<string, number>;
}

/** What there is to do this week; opens the week's row. Null when no assistant is connected. */
async function openWeek(
  db: DbExecutor,
  weekStart: string,
  now: Date,
  assistantsOf: (tx: DbExecutor) => Promise<AiAssistant[]>,
): Promise<Plan | null> {
  return inSystem(db, async (tx) => {
    const assistants = await assistantsOf(tx);
    if (assistants.length === 0) return null;
    const active = await tx
      .select({
        id: schema.aiVisibilityPrompts.id,
        text: schema.aiVisibilityPrompts.text,
        city: schema.cities.name,
      })
      .from(schema.aiVisibilityPrompts)
      .leftJoin(schema.cities, eq(schema.cities.id, schema.aiVisibilityPrompts.cityId))
      .where(eq(schema.aiVisibilityPrompts.active, true))
      .orderBy(asc(schema.aiVisibilityPrompts.position), asc(schema.aiVisibilityPrompts.id));
    const prompts = active.filter((p) => !looksPersonal(p.text));
    // An answer put away counts as asked: the owner saw it and did not want it.
    const answers = await tx
      .select({ engine: runs.engine, promptId: runs.promptId })
      .from(runs)
      .where(eq(runs.weekStart, weekStart));
    const asked = new Set(answers.map((a) => askedKey(a.engine, a.promptId)));
    if (questionsToAsk(prompts, assistants, asked).length > 0) {
      const capUsdMicros = await loadCapMicros(tx, now);
      const open = { status: "running", stopReason: null, finishedAt: null, capUsdMicros };
      await tx
        .insert(weeks)
        .values({ weekStart, startedAt: now, ...open })
        .onConflictDoUpdate({ target: weeks.weekStart, set: open });
    }
    const costs = await tx
      .select({ engine: runs.engine, dearest: max(runs.costUsdMicros) })
      .from(runs)
      .where(isNotNull(runs.weekStart))
      .groupBy(runs.engine);
    return {
      assistants,
      prompts,
      asked,
      held: active.length - prompts.length,
      ours: { phone: (await loadCompanyLegal(tx, now)).phone ?? null },
      dearest: new Map(costs.map((c) => [c.engine, c.dearest ?? 0])),
    };
  });
}

/** Adds the call's highest price to the week's cost; false when it would pass the cap. */
async function reserve(db: DbExecutor, weekStart: string, amount: number): Promise<boolean> {
  return inSystem(db, async (tx) => {
    const rows = await tx
      .update(weeks)
      .set({ costUsdMicros: sql`${weeks.costUsdMicros} + ${amount}` })
      .where(
        and(eq(weeks.weekStart, weekStart), sql`${weeks.costUsdMicros} + ${amount} <= ${weeks.capUsdMicros}`),
      )
      .returning({ week: weeks.weekStart });
    return rows.length === 1;
  });
}

/** Puts the real price in place of the reserved one. */
const settle = (tx: DbExecutor, weekStart: string, reserved: number, real: number) =>
  tx
    .update(weeks)
    .set({ costUsdMicros: sql`${weeks.costUsdMicros} + ${real - reserved}` })
    .where(eq(weeks.weekStart, weekStart));

async function saveAnswer(
  db: DbExecutor,
  weekStart: string,
  prompt: Plan["prompts"][number],
  assistant: AiAssistant,
  reply: AiReply,
  reserved: number,
  ours: OurMarks,
  at: Date,
): Promise<void> {
  const reading = readAnswer(reply, ours);
  await inSystem(db, async (tx) => {
    await settle(tx, weekStart, reserved, reply.costUsdMicros);
    await tx.insert(runs).values({
      promptId: prompt.id,
      question: prompt.text,
      engine: assistant.engine,
      ranAt: at,
      weekStart,
      mentioned: reading.mentioned,
      position: reading.position,
      competitors: reading.competitors.map((name) => cutText(name, 160)),
      excerpt: cutText(reading.excerpt, 600),
      citedUrls: reply.cited.slice(0, 10).map((page) => page.url),
      model: cutText(reply.model, 100),
      inputTokens: reply.inputTokens,
      outputTokens: reply.outputTokens,
      searches: reply.searches,
      costUsdMicros: reply.costUsdMicros,
    });
  });
}

/**
 * Runs this week's check, or goes on with it. Null when no assistant is connected; a week that is
 * already complete is left as it is.
 */
export async function runWeeklyCheck(
  db: DbExecutor,
  {
    now = () => new Date(),
    signal,
    assistantsOf = connectedAssistants,
  }: {
    now?: () => Date;
    signal?: AbortSignal;
    assistantsOf?: (tx: DbExecutor) => Promise<AiAssistant[]>;
  } = {},
): Promise<WeeklyCheckResult | null> {
  const startedAt = now();
  const weekStart = weekStartOf(startedAt);
  const plan = await openWeek(db, weekStart, startedAt, assistantsOf);
  if (!plan) return null;
  const { assistants, prompts, asked, ours, dearest } = plan;

  const todo = questionsToAsk(prompts, assistants, asked);
  const errors = new Map<string, AiEngineErrorCode>();
  const failures = new Map<string, number>();
  const givenUp = new Set<string>();
  let stopReason: WeeklyCheckResult["stopReason"] = null;
  let answered = 0;

  for (const { prompt, assistant } of todo) {
    if (signal?.aborted) break;
    const { engine } = assistant;
    if (givenUp.has(engine)) continue;
    const reserved = Math.max(assistant.ceilingUsdMicros, dearest.get(engine) ?? 0);
    if (!(await reserve(db, weekStart, reserved))) {
      stopReason = "cost_cap";
      break;
    }
    let cost = reserved;
    try {
      const reply = await assistant.ask({ text: prompt.text, city: prompt.city }, signal);
      cost = reply.costUsdMicros;
      await saveAnswer(db, weekStart, prompt, assistant, reply, reserved, ours, now());
      asked.add(askedKey(engine, prompt.id));
      answered += 1;
      failures.delete(engine);
    } catch (error) {
      // Not the provider's doing (the database, say): the reserved sum stays counted.
      if (!(error instanceof AiEngineError)) throw error;
      cost = error.costUsdMicros ?? reserved;
      await inSystem(db, (tx) => settle(tx, weekStart, reserved, cost));
      if (signal?.aborted) break;
      errors.set(engine, error.code);
      const inRow = (failures.get(engine) ?? 0) + 1;
      failures.set(engine, inRow);
      if (error.fatal || inRow >= MAX_FAILURES_IN_ROW) givenUp.add(engine);
    }
    if (cost > reserved) {
      stopReason = "cost_unexpected";
      break;
    }
  }

  const engines: AiWeekEngine[] = assistants.map(({ engine, model }) => {
    const done = prompts.filter((p) => asked.has(askedKey(engine, p.id))).length;
    const error = done < prompts.length ? (errors.get(engine) ?? null) : null;
    return { engine, model, planned: prompts.length, answered: done, error };
  });
  const complete = engines.every((e) => e.answered === e.planned);
  const result: Omit<WeeklyCheckResult, "costUsdMicros"> = {
    weekStart,
    status: complete ? "complete" : "incomplete",
    stopReason: complete ? null : stopReason,
    answered,
    engines,
    held: plan.held,
    gaveUp: givenUp.size,
  };
  // Nothing was left to ask: the week was closed by an earlier run.
  if (todo.length === 0) return { ...result, costUsdMicros: 0 };
  return { ...result, costUsdMicros: await closeWeek(db, result, now()) };
}

const dollars = (micros: number) => `US$ ${(micros / 1_000_000).toFixed(2).replace(".", ",")}`;

/** Closes the run in one transaction: the week's row, the journal and the owner's messages. */
async function closeWeek(
  db: DbExecutor,
  run: Omit<WeeklyCheckResult, "costUsdMicros">,
  now: Date,
): Promise<number> {
  const { weekStart, stopReason } = run;
  const complete = run.status === "complete";
  return inSystem(db, async (tx) => {
    const [week] = await tx
      .update(weeks)
      .set({
        status: run.status,
        stopReason,
        engines: run.engines,
        finishedAt: now,
      })
      .where(eq(weeks.weekStart, weekStart))
      .returning();
    const figures = await loadWeeks(tx, weekStart);
    const current = figures.find((f) => f.weekStart === weekStart);
    const count = (key: "planned" | "answered") => run.engines.reduce((sum, e) => sum + e[key], 0);
    const failed = run.engines.filter((e) => e.error !== null);
    const amiss = complete ? null : (stopReason?.toUpperCase() ?? "ANSWERS_MISSING");
    await recordAuditEvent(tx, systemContext("job"), {
      section: "marketing",
      action: "job_run",
      entityType: "ai_visibility_week",
      entityId: weekStart,
      summaryRu:
        `ИИ-ассистенты спрошены: ответов ${count("answered")} из ${count("planned")}, ` +
        `Casa Prumo названа в ${current?.mentions ?? 0}, расход ${dollars(week!.costUsdMicros)}` +
        (stopReason === "cost_cap" ? ", остановлено на лимите расходов" : "") +
        (stopReason === "cost_unexpected" ? ", остановлено: ответ стоил дороже ожидаемого" : "") +
        (failed.length > 0
          ? `, не ответили: ${failed.map((e) => engineNames[e.engine as keyof typeof engineNames]).join(", ")}`
          : "") +
        (run.held > 0 ? `, вопросов с личными данными не отправлено ${run.held}` : ""),
      diff: {
        after: {
          engines: run.engines,
          answeredNow: run.answered,
          costUsdMicros: week!.costUsdMicros,
          capUsdMicros: week!.capUsdMicros,
          held: run.held,
        },
      },
      ...(amiss && { result: "error" as const, errorCode: amiss }),
    });
    if (current) await tellOwner(tx, weekStart, week!.alerted, { ...current, complete }, figures, now);
    return week!.costUsdMicros;
  });
}

/** The figures of the week and of those before it, newest first; an answer put away is not in them. */
async function loadWeeks(tx: DbExecutor, upTo: string): Promise<(WeekFigures & { weekStart: string })[]> {
  const rows = await tx
    .select({
      weekStart: weeks.weekStart,
      status: weeks.status,
      mentioned: runs.mentioned,
      competitors: runs.competitors,
    })
    .from(weeks)
    .innerJoin(runs, and(eq(runs.weekStart, weeks.weekStart), isNull(runs.deletedAt)))
    .where(sql`${weeks.weekStart} <= ${upTo}`)
    .orderBy(desc(weeks.weekStart));
  const byWeek = Map.groupBy(rows, (r) => r.weekStart);
  return [...byWeek].map(([weekStart, answers]) => ({
    weekStart,
    answers: answers.length,
    mentions: answers.filter((a) => a.mentioned).length,
    complete: answers[0]!.status === "complete",
    competitors: answers.flatMap((a) => a.competitors),
  }));
}

/** Queues what §22.2 says is news, each rule once a week, in the transaction that closes the run. */
async function tellOwner(
  tx: DbExecutor,
  weekStart: string,
  told: readonly string[],
  week: WeekFigures,
  figures: readonly (WeekFigures & { weekStart: string })[],
  now: Date,
): Promise<void> {
  const [before] = await tx
    .select({ id: runs.id })
    .from(runs)
    .where(
      and(
        eq(runs.mentioned, true),
        isNull(runs.deletedAt),
        or(isNull(runs.weekStart), lt(runs.weekStart, weekStart)),
      ),
    )
    .limit(1);
  const alerts = weekAlerts(
    week,
    figures.filter((f) => f.weekStart < weekStart),
    before !== undefined,
  ).filter((a) => !told.includes(a.rule));
  if (alerts.length === 0) return;
  for (const alert of alerts)
    await queueNotification(
      tx,
      {
        event: "aiVisibility",
        entityType: "ai_visibility_week",
        entityId: `${weekStart}:${alert.rule}`,
        texts: aiAlertTexts(alert),
      },
      now,
      { inTransaction: true },
    );
  await tx
    .update(weeks)
    .set({ alerted: [...told, ...alerts.map((a) => a.rule)] })
    .where(eq(weeks.weekStart, weekStart));
}
