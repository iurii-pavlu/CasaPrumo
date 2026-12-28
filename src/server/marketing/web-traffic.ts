/**
 * Reads the site's visits into `web_traffic_daily` (C-24, docs/BACKEND.md
 * §20.1), called by the job of `src/server/jobs/web-traffic.ts`. The rules are
 * those of the ad spend read (`ad-sync.ts`): the whole answer first, then one
 * transaction with the days, the state and the journal; a failed read writes
 * nothing but its reason; a repeated one changes nothing.
 */
import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import {
  siteSyncErrorCodes,
  TRAFFIC_REREAD_DAYS,
  type SiteSyncErrorCode,
  type SiteTraffic,
} from "@/features/marketing/site-traffic";
import { formatDate, localDateOf } from "@/lib/dates";
import { setRowScope, systemScope } from "@/server/access/rows";
import { AdsError } from "@/server/ads/errors";
import type { SiteAnalytics } from "@/server/analytics/types";
import { recordAuditEvent, systemContext, withAudit, type DbExecutor } from "@/server/audit";
import { STALE_HOURS } from "./ad-spend-read";
import { addDays, SYNC_MAX_DAYS, syncRange } from "./ad-sync-days";
import { planTraffic, type TrafficDay } from "./web-traffic-days";

const days = schema.webTrafficDaily;
const state = schema.webTrafficSync;

const figures = {
  date: days.date,
  sessions: days.sessions,
  whatsappClicks: days.whatsappClicks,
  aiSessions: days.aiSessions,
  aiWhatsappClicks: days.aiWhatsappClicks,
};

/** One read at a time: the 06:15 one and one started by hand. */
const lockTraffic = (tx: DbExecutor) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext('cp:web_traffic'))`);

const codeOf = (error: unknown): SiteSyncErrorCode =>
  siteSyncErrorCodes.find((code) => error instanceof AdsError && code === error.code) ?? "INTERNAL";

export interface TrafficResult {
  from: string;
  to: string;
  changed: number;
  leftOut: number;
}

/** One whole read. Throws what the platform threw, after noting it for the screen. */
export async function syncWebTraffic(
  db: DbExecutor,
  analytics: SiteAnalytics,
  { now = new Date(), signal }: { now?: Date; signal?: AbortSignal } = {},
): Promise<TrafficResult> {
  try {
    const today = localDateOf(now);
    const [last] = await db.transaction(async (tx) => {
      await setRowScope(tx, systemScope);
      return tx.select({ through: state.coveredThrough }).from(state);
    });
    // The first read goes back as far as any: the site may have been counted for a while.
    const covered = last?.through ?? addDays(today, -SYNC_MAX_DAYS - 1);
    const range = syncRange(today, covered, TRAFFIC_REREAD_DAYS);
    const report = await analytics.dailyTraffic(range, signal);
    signal?.throwIfAborted();

    return await withAudit(db, systemContext("job"), async (tx, audit) => {
      await setRowScope(tx, systemScope);
      await lockTraffic(tx);
      const saved: TrafficDay[] = await tx
        .select(figures)
        .from(days)
        .where(and(gte(days.date, range.from), lte(days.date, range.to)));
      const [first] = await tx
        .select({
          visit: sql<string | null>`min(${days.date})::text`,
          press: sql<string | null>`(min(${days.date}) filter (where ${days.whatsappClicks} > 0))::text`,
        })
        .from(days);
      const plan = planTraffic({ report, saved, first: first!, range, today });

      if (plan.changed.length > 0)
        await tx
          .insert(days)
          .values(plan.changed.map((d) => ({ ...d, createdAt: now, updatedAt: now })))
          .onConflictDoUpdate({
            target: days.date,
            set: {
              sessions: sql`excluded.sessions`,
              whatsappClicks: sql`excluded.whatsapp_clicks`,
              aiSessions: sql`excluded.ai_sessions`,
              aiWhatsappClicks: sql`excluded.ai_whatsapp_clicks`,
              updatedAt: sql`excluded.updated_at`,
            },
          });
      await saveState(tx, {
        lastOkAt: now,
        coveredThrough: range.to,
        leftOut: plan.leftOut.length,
        errorCode: null,
        errorAt: null,
        updatedAt: now,
      });
      const result = { ...range, changed: plan.changed.length, leftOut: plan.leftOut.length };
      const before = new Map(saved.map(({ date, ...day }) => [date, day]));
      audit.record({
        section: "marketing",
        action: "job_run",
        entityType: "web_traffic",
        entityId: "ga4",
        summaryRu:
          `Посещения сайта прочитаны из Google Analytics за ${formatDate(range.from)} – ${formatDate(range.to)}: ` +
          `изменено дней ${result.changed}` +
          (result.leftOut > 0 ? `, оставлено как было ${result.leftOut}` : ""),
        diff: {
          after: { ...result, leftOut: plan.leftOut },
          ...Object.fromEntries(
            plan.changed.map(({ date, ...day }) => [date, { before: before.get(date) ?? null, after: day }]),
          ),
        },
        ...(result.leftOut > 0 && { result: "error" as const, errorCode: "SITE_DAYS_LEFT_OUT" }),
      });
      return result;
    });
  } catch (error) {
    try {
      await noteTrafficError(db, error, now);
    } catch {
      // The first error is the one to tell; without a database neither can be noted.
      console.error(JSON.stringify({ level: "error", msg: "web traffic sync: the error was not noted" }));
    }
    throw error;
  }
}

/** Keeps a failed read for the screen; the journal gets the first failure of a kind, not every retry. */
export async function noteTrafficError(
  db: DbExecutor,
  error: unknown,
  now: Date = new Date(),
): Promise<void> {
  const code = codeOf(error);
  await db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    await lockTraffic(tx);
    const [before] = await tx.select().from(state);
    const again = before?.errorCode === code;
    await saveState(tx, { errorCode: code, errorAt: again ? before.errorAt : now, updatedAt: now });
    if (again) return;
    await recordAuditEvent(tx, systemContext("job"), {
      section: "marketing",
      action: "job_run",
      entityType: "web_traffic",
      entityId: "ga4",
      summaryRu: "Посещения сайта не прочитаны из Google Analytics, сохранённые дни не изменились",
      result: "error",
      errorCode: code,
    });
  });
}

/** GA4_* was emptied: the state goes, so no screen warns about reads nobody expects. The days stay. */
export async function noteTrafficDisconnected(db: DbExecutor, now: Date = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    await lockTraffic(tx);
    const [before] = await tx.select().from(state);
    if (!before || (before.lastOkAt === null && before.errorCode === null)) return;
    await saveState(tx, {
      lastOkAt: null,
      coveredThrough: null,
      leftOut: 0,
      errorCode: null,
      errorAt: null,
      updatedAt: now,
    });
    await recordAuditEvent(tx, systemContext("job"), {
      section: "marketing",
      action: "job_run",
      entityType: "web_traffic",
      entityId: "ga4",
      summaryRu: "Google Analytics отключён от панели: посещения сайта больше не загружаются",
      diff: { before: { through: before.coveredThrough, error: before.errorCode } },
    });
  });
}

const saveState = (tx: DbExecutor, set: Omit<typeof state.$inferInsert, "id">) =>
  tx
    .insert(state)
    .values({ id: 1, ...set })
    .onConflictDoUpdate({ target: state.id, set });

/** Days the card may ask about: a 60-day sprint and some more. */
const SHOWN_DAYS = 120;

/** What the site card shows; null while Google Analytics was never connected. */
export async function loadSiteTraffic(db: DbExecutor, now: Date): Promise<SiteTraffic | null> {
  const [row] = await db.select().from(state).where(eq(state.id, 1));
  const rows = await db
    .select(figures)
    .from(days)
    .where(gte(days.date, addDays(localDateOf(now), -SHOWN_DAYS)))
    .orderBy(asc(days.date));
  const connected = row && (row.lastOkAt !== null || row.errorCode !== null);
  if (!connected && rows.length === 0) return null;
  return {
    sync: connected
      ? {
          last:
            row.lastOkAt && row.coveredThrough
              ? { readAt: row.lastOkAt.toISOString(), through: row.coveredThrough }
              : null,
          stale: row.lastOkAt !== null && now.getTime() - row.lastOkAt.getTime() > STALE_HOURS * 3_600_000,
          leftOut: row.leftOut,
          error:
            row.errorCode && row.errorAt
              ? {
                  code: siteSyncErrorCodes.find((code) => code === row.errorCode) ?? "INTERNAL",
                  at: row.errorAt.toISOString(),
                }
              : null,
        }
      : null,
    days: rows.map((d) => ({ ...d, cityId: null })),
  };
}
