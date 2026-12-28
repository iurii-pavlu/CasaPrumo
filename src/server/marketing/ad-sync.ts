/**
 * Reads the spend of an ad platform into `ad_spend_daily` (C-20, C-23,
 * docs/BACKEND.md §20.1), called by the jobs of `src/server/jobs/ads-spend.ts`.
 *
 * - The platform is read first, whole; only then one transaction writes the
 *   days, the links, the state and the journal. A read that fails half way
 *   writes nothing but its error.
 * - Repeating a read writes nothing new: days are compared, never added up.
 * - The platform wins over a typed or CSV day of the same campaign; the
 *   journal keeps the replaced figures and how they were entered.
 */
import { eq, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import {
  SPEND_REREAD_DAYS,
  spendKey,
  type AdSyncErrorCode,
  type CsvChannel,
} from "@/features/marketing/ad-spend";
import { formatDate, localDateOf } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { setRowScope, systemScope } from "@/server/access/rows";
import { AdsError } from "@/server/ads/errors";
import type { AdsPlatform } from "@/server/ads/types";
import {
  recordAuditEvent,
  systemContext,
  withAudit,
  type AuditRecorder,
  type DbExecutor,
} from "@/server/audit";
import { lockSpend, writeDays, type Campaign } from "./ad-spend";
import { loadCampaignDays } from "./ad-spend-read";
import { planSync, syncRange, type Link } from "./ad-sync-days";
import { CHANNEL_RU } from "./campaigns";

export interface SyncResult {
  from: string;
  to: string;
  changed: number;
  leftOut: number;
  gone: number;
  missingCents: number;
  extraCents: number;
  unlinked: number;
}

const links = schema.adPlatformCampaigns;
const state = schema.adPlatformSync;

/** One whole read of one platform. Throws what the platform threw, after noting it for the screen. */
export async function syncAdSpend(
  db: DbExecutor,
  platform: AdsPlatform,
  { now = new Date(), signal }: { now?: Date; signal?: AbortSignal } = {},
): Promise<SyncResult> {
  try {
    const today = localDateOf(now);
    const [last] = await db.transaction(async (tx) => {
      await setRowScope(tx, systemScope);
      return tx
        .select({ through: state.coveredThrough })
        .from(state)
        .where(eq(state.channel, platform.channel));
    });
    const range = syncRange(today, last?.through ?? null, SPEND_REREAD_DAYS[platform.channel]);
    const report = await platform.dailySpend(range, signal);
    signal?.throwIfAborted();

    return await withAudit(db, systemContext("job"), async (tx, audit) => {
      await setRowScope(tx, systemScope);
      await lockSpend(tx);
      const campaigns = await tx
        .select()
        .from(schema.campaigns)
        .where(eq(schema.campaigns.channel, platform.channel));
      const byId = new Map(campaigns.map((c) => [c.id, c]));
      const known = await tx.select().from(links).where(eq(links.channel, platform.channel));
      const saved = await loadCampaignDays(tx, [...byId.keys()], range);
      const { channel } = platform;
      const plan = planSync({ report, known, campaigns, channel, saved, range, today });
      const { links: linked, missing, extra } = plan;

      await saveLinks(tx, audit, channel, linked, byId, now);
      if (plan.changed.length > 0)
        await writeDays(tx, audit, {
          actorId: null,
          days: plan.changed,
          before: new Map(saved.map((d) => [spendKey(d), d])),
          campaigns: byId,
          source: "api",
          now,
        });
      await saveState(tx, channel, {
        lastOkAt: now,
        coveredThrough: range.to,
        leftOut: plan.leftOut.length,
        goneDays: plan.gone.length,
        missingCents: missing.cents,
        missingDays: missing.dates.length,
        extraCents: extra.cents,
        extraDays: extra.dates.length,
        errorCode: null,
        errorAt: null,
        updatedAt: now,
      });
      const unlinked = linked.filter((l) => l.campaignId === null && l.recentSpendCents > 0).length;
      const result = {
        ...range,
        changed: plan.changed.length,
        leftOut: plan.leftOut.length,
        gone: plan.gone.length,
        missingCents: missing.cents,
        extraCents: extra.cents,
        unlinked,
      };
      const named = (days: typeof plan.gone) =>
        days.slice(0, 50).map((d) => ({ campaign: byId.get(d.campaignId)?.code ?? null, date: d.date }));
      const amiss =
        result.leftOut > 0 ? "AD_DAYS_LEFT_OUT" : missing.cents + extra.cents > 0 ? "AD_SPEND_DIFFERS" : null;
      audit.record({
        section: "marketing",
        action: "job_run",
        entityType: "ad_platform_sync",
        entityId: channel,
        summaryRu:
          `Расходы ${CHANNEL_RU[channel]} прочитаны за ${formatDate(range.from)} – ${formatDate(range.to)}: ` +
          `изменено дней ${result.changed}` +
          (result.leftOut > 0 ? `, оставлено как было ${result.leftOut}` : "") +
          (result.gone > 0 ? `, сохранено дней пропавших кампаний ${result.gone}` : "") +
          (missing.cents > 0 ? `, в панели меньше, чем в кабинете, на ${formatMoney(missing.cents)}` : "") +
          (extra.cents > 0 ? `, в панели больше, чем в кабинете, на ${formatMoney(extra.cents)}` : "") +
          (unlinked > 0 ? `, кампаний без кода ${unlinked}` : ""),
        diff: {
          after: {
            ...result,
            leftOut: named(plan.leftOut),
            gone: named(plan.gone),
            missingDates: missing.dates,
            extraDates: extra.dates,
          },
        },
        ...(amiss && { result: "error" as const, errorCode: amiss }),
      });
      return result;
    });
  } catch (error) {
    try {
      await noteSyncError(db, platform.channel, error instanceof AdsError ? error.code : "INTERNAL", now);
    } catch {
      // The first error is the one to tell; without a database neither can be noted.
      console.error(JSON.stringify({ level: "error", msg: "ad spend sync: the error was not noted" }));
    }
    throw error;
  }
}

/** Keeps a failed read for the screen; the journal gets the first failure of a kind, not every retry. */
export async function noteSyncError(
  db: DbExecutor,
  channel: CsvChannel,
  code: AdSyncErrorCode,
  now: Date = new Date(),
): Promise<void> {
  await db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    await lockSpend(tx);
    const [before] = await tx.select().from(state).where(eq(state.channel, channel));
    const again = before?.errorCode === code;
    await saveState(tx, channel, {
      errorCode: code,
      errorAt: again ? before.errorAt : now,
      updatedAt: now,
    });
    if (again) return;
    await recordAuditEvent(tx, systemContext("job"), {
      section: "marketing",
      action: "job_run",
      entityType: "ad_platform_sync",
      entityId: channel,
      summaryRu: `Расходы ${CHANNEL_RU[channel]} не прочитаны, внесённые дни не изменились`,
      result: "error",
      errorCode: code,
    });
  });
}

/** The platform's variables were emptied: its state goes, so no screen warns about reads nobody expects. */
export async function noteDisconnected(
  db: DbExecutor,
  channel: CsvChannel,
  now: Date = new Date(),
): Promise<void> {
  await db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    await lockSpend(tx);
    const [before] = await tx.select().from(state).where(eq(state.channel, channel));
    if (!before || (before.lastOkAt === null && before.errorCode === null)) return;
    await saveState(tx, channel, {
      lastOkAt: null,
      coveredThrough: null,
      leftOut: 0,
      goneDays: 0,
      missingCents: 0,
      missingDays: 0,
      extraCents: 0,
      extraDays: 0,
      errorCode: null,
      errorAt: null,
      updatedAt: now,
    });
    await recordAuditEvent(tx, systemContext("job"), {
      section: "marketing",
      action: "job_run",
      entityType: "ad_platform_sync",
      entityId: channel,
      summaryRu: `${CHANNEL_RU[channel]} отключена от панели: расход больше не загружается сам`,
      diff: { before: { through: before.coveredThrough, error: before.errorCode } },
    });
  });
}

type State = typeof state.$inferInsert;

const saveState = (tx: DbExecutor, channel: CsvChannel, set: Omit<State, "channel">) =>
  tx
    .insert(state)
    .values({ channel, ...set })
    .onConflictDoUpdate({ target: state.channel, set });

/** Every campaign of the report, with one journal entry per new or moved link. */
async function saveLinks(
  tx: DbExecutor,
  audit: AuditRecorder,
  channel: CsvChannel,
  linked: readonly Link[],
  campaigns: ReadonlyMap<string, Campaign>,
  now: Date,
): Promise<void> {
  if (linked.length === 0) return;
  await tx
    .insert(links)
    .values(
      linked.map((l) => ({
        channel,
        externalId: l.externalId,
        name: l.name,
        campaignId: l.campaignId,
        recentSpendCents: l.recentSpendCents,
        lastSpendDay: l.lastSpendDay,
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      })),
    )
    .onConflictDoUpdate({
      target: [links.channel, links.externalId],
      set: {
        name: sql`excluded.name`,
        campaignId: sql`excluded.campaign_id`,
        recentSpendCents: sql`excluded.recent_spend_cents`,
        lastSpendDay: sql`excluded.last_spend_day`,
        lastSeenAt: sql`excluded.last_seen_at`,
        updatedAt: sql`excluded.updated_at`,
      },
    });
  for (const link of linked) {
    if (link.campaignId === null || link.campaignId === link.was) continue;
    const code = campaigns.get(link.campaignId)!.code;
    const old = link.was === null ? null : (campaigns.get(link.was)?.code ?? null);
    audit.record({
      section: "marketing",
      action: "update",
      entityType: "campaign",
      entityId: link.campaignId,
      summaryRu:
        `Расход кампании ${CHANNEL_RU[channel]} «${link.name}» теперь считается за ${code}` +
        (old ? `, раньше за ${old}` : ""),
      diff: { before: { campaign: old }, after: { campaign: code } },
    });
  }
}
