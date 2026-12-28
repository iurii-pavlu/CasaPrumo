/**
 * The freshness strip of Metrics (C-13, docs/BACKEND.md §20.3): where the
 * numbers come from, when each source last brought something, and which one
 * should have by now. A source with no sync yet says so and is no warning.
 *
 * To connect a source (GA4 with C-24, the bot with C-14, the assistants with
 * C-25, the Meta and Google Ads syncs of C-20 and C-23): read its last good
 * sync in `loadDataSources` and give `dataSourcesOf` a `synced` line for it.
 */
import { and, desc, eq, isNull, max } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { DataSource } from "@/features/metrics/data";
import { spendFreshness, type SpendFreshness } from "@/features/marketing/ad-spend";
import type { CampaignChannel } from "@/features/marketing/campaign-logic";
import type { DbExecutor } from "@/server/audit/types";
import { isTestDeployment } from "@/server/deployment";
import { loadSpendTotals } from "@/server/marketing/ad-spend-read";
import { pixTestMode } from "@/server/payments/app-provider";
import { localDate } from "@/server/repositories/db/shared";

/** A source that brought nothing for longer is a warning (BACKEND §20.3). */
export const STALE_AFTER_MS = 26 * 3_600_000;

export interface SourceFacts {
  now: Date;
  /** The Vercel test site: no background job runs there. */
  testDeployment: boolean;
  /** Pix runs on the stand-in bank. */
  pixTest: boolean;
  /** Ad channels with spend entered. */
  spend: readonly { channel: CampaignChannel; last: SpendFreshness }[];
  /** Ad channels with a running campaign. */
  running: ReadonlySet<CampaignChannel>;
  lastLeadAt: Date | null;
  /** The last good run of each job. */
  pixReconciledAt: Date | null;
  /** The older of the two jobs behind the stored numbers. */
  calculatedAt: Date | null;
}

const isStale = (at: Date, now: Date) => now.getTime() - at.getTime() > STALE_AFTER_MS;

/** What a background job brings. */
function jobSource(id: DataSource["id"], at: Date | null, facts: SourceFacts): DataSource {
  if (facts.testDeployment) return { id, status: "waiting", note: "noJobs" };
  // The jobs start with the server, so one that never went well is late already.
  if (at === null) return { id, status: "stale", note: "never" };
  return { id, status: isStale(at, facts.now) ? "stale" : "ok", note: "synced", at: at.toISOString() };
}

/**
 * Ad spend typed or imported by hand. It is late only while a campaign of the
 * channel runs: nothing entered for 26 hours, or nothing for yesterday.
 */
function spendSource(id: DataSource["id"], channel: CampaignChannel, facts: SourceFacts): DataSource {
  const running = facts.running.has(channel);
  const last = facts.spend.find((s) => s.channel === channel)?.last;
  if (!last)
    return running
      ? { id, status: "stale", note: "runningNoSpend" }
      : { id, status: "waiting", note: "noSpend" };
  const yesterday = localDate(new Date(facts.now.getTime() - 86_400_000));
  const late = isStale(new Date(last.savedAt), facts.now) || last.date < yesterday;
  return {
    id,
    status: running && late ? "stale" : "manual",
    note: last.source === "csv" ? "csv" : "typed",
    at: last.savedAt,
    through: last.date,
  };
}

/** The strip's lines, in the screen's order. */
export function dataSourcesOf(facts: SourceFacts): DataSource[] {
  return [
    spendSource("meta", "meta", facts),
    spendSource("googleAds", "google_ads", facts),
    { id: "ga4", status: "waiting", note: "notConnected" },
    { id: "manychat", status: "waiting", note: "notConnected" },
    { id: "ai", status: "waiting", note: "notConnected" },
    facts.pixTest
      ? { id: "pix", status: "waiting", note: "testMode" }
      : jobSource("pix", facts.pixReconciledAt, facts),
    {
      id: "whatsapp",
      status: "manual",
      note: facts.lastLeadAt ? "leads" : "noLeads",
      at: facts.lastLeadAt?.toISOString() ?? null,
    },
    { id: "gbp", status: "waiting", note: "waitingApi" },
    jobSource("panel", facts.calculatedAt, facts),
  ];
}

/** When the job last finished well, or null. */
async function lastGoodRun(db: DbExecutor, job: string): Promise<Date | null> {
  const [run] = await db
    .select({ at: schema.jobRuns.finishedAt })
    .from(schema.jobRuns)
    .where(and(eq(schema.jobRuns.job, job), eq(schema.jobRuns.status, "ok")))
    .orderBy(desc(schema.jobRuns.startedAt))
    .limit(1);
  return run?.at ?? null;
}

/** Reads the facts under the reader's row scope: call it inside `withRowScope`. */
export async function loadDataSources(
  db: DbExecutor,
  now: Date,
  testDeployment: boolean = isTestDeployment(),
): Promise<DataSource[]> {
  const campaigns = await db
    .select({
      id: schema.campaigns.id,
      channel: schema.campaigns.channel,
      active: schema.campaigns.active,
    })
    .from(schema.campaigns);
  const totals = await loadSpendTotals(db);
  const [lead] = await db
    .select({ at: max(schema.leads.createdAt) })
    .from(schema.leads)
    .where(isNull(schema.leads.deletedAt));
  const steps = await lastGoodRun(db, "metric_events_sync");
  const values = await lastGoodRun(db, "metrics_refresh");
  return dataSourcesOf({
    now,
    testDeployment,
    pixTest: pixTestMode(),
    spend: spendFreshness(
      campaigns.map((c) => ({ channel: c.channel, lastSpend: totals.get(c.id)?.last ?? null })),
    ),
    running: new Set(campaigns.filter((c) => c.active).map((c) => c.channel)),
    lastLeadAt: lead?.at ?? null,
    pixReconciledAt: await lastGoodRun(db, "inter_pix_reconcile"),
    calculatedAt: steps && values ? (steps < values ? steps : values) : null,
  });
}
