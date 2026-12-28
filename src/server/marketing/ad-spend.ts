/**
 * Ad spend per campaign and day on the server (C-04): typed by hand or
 * imported from a CSV of Meta Ads Manager or Google Ads, by the owner or a
 * manager. The rules are the screen's own (`src/features/marketing/ad-spend.ts`),
 * checked again here, the person again from `users`.
 *
 * - One row per campaign and day: a day entered again replaces it, so nothing
 *   is counted twice. A save names the version it saw; a day that changed
 *   meanwhile is refused (STALE) and nothing of an import is written.
 * - All saves wait for each other (one advisory lock), so two people adding
 *   the same day cannot overwrite each other unseen.
 * - Every campaign touched has one journal entry with the days before and
 *   after, in the same transaction (invariant 7).
 * - The automatic reads (C-20, C-23, `ad-sync.ts`) write through `writeDays` too.
 * - Never a ledger row: the card charge is the ledger expense, so the P&L
 *   counts the money once (docs/BACKEND.md §20.1).
 */
import { eq, inArray, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { CsvColumns } from "@/features/marketing/ad-csv";
import {
  isSpendEntry,
  MAX_IMPORT_DAYS,
  parseSpendForm,
  sameFigures,
  spendKey,
  type CsvChannel,
  type SpendDay,
  type SpendEntry,
  type SpendForm,
  type SpendFormErrors,
  type SpendSource,
} from "@/features/marketing/ad-spend";
import { formatDate, localDateOf } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { diffOf, type AuditDiff } from "@/server/audit/diff";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { figuresOf, loadSavedDays } from "./ad-spend-read";
import { assertStaff, CHANNEL_RU, UUID } from "./campaigns";

export type SpendErrorCode = "INVALID" | "NOT_FOUND" | "STALE" | "UNCHANGED";

/** The save is refused; nothing was written. */
export class SpendError extends Error {
  readonly code: SpendErrorCode;
  readonly errors: SpendFormErrors;
  /** STALE by hand: the day as it is saved now. */
  readonly current: SpendDay | null;
  constructor(
    code: SpendErrorCode,
    message: string,
    more: { errors?: SpendFormErrors; current?: SpendDay | null } = {},
  ) {
    super(message);
    this.name = "SpendError";
    this.code = code;
    this.errors = more.errors ?? {};
    this.current = more.current ?? null;
  }
}

/** A day to save and the version the screen showed; null when it showed none. */
export interface SeenEntry extends SpendEntry {
  seen: number | null;
}

export type Campaign = typeof schema.campaigns.$inferSelect;

/** Every writer of spend waits for the others until its transaction ends. */
export const lockSpend = (tx: DbExecutor) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext('cp:ad_spend'))`);

/** Saves the days a person typed or imported; returns how many differed. */
async function saveDays(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  entries: readonly SeenEntry[],
  campaigns: ReadonlyMap<string, Campaign>,
  source: SpendSource,
  now: Date,
): Promise<{ saved: number; unchanged: number }> {
  await lockSpend(tx);
  const before = new Map((await loadSavedDays(tx, entries)).map((d) => [spendKey(d), d]));
  for (const entry of entries) {
    const current = before.get(spendKey(entry)) ?? null;
    if ((current?.version ?? null) !== entry.seen)
      throw new SpendError("STALE", "A day changed since the screen showed it", { current });
  }
  const changed = entries.filter((e) => {
    const current = before.get(spendKey(e));
    return !current || !sameFigures(current, e);
  });
  if (changed.length === 0) throw new SpendError("UNCHANGED", "Every day is already saved like this");
  await writeDays(tx, audit, { actorId, days: changed, before, campaigns, source, now });
  return { saved: changed.length, unchanged: entries.length - changed.length };
}

/**
 * Writes days that differ from `before`, one journal entry per campaign. The
 * caller holds `lockSpend` and read `before` under it. `actorId` is null for
 * the automatic reads (C-20, C-23); their entries say what each replaced day was
 * entered by.
 */
export async function writeDays(
  tx: DbExecutor,
  audit: AuditRecorder,
  {
    actorId,
    days: changed,
    before,
    campaigns,
    source,
    now,
  }: {
    actorId: string | null;
    days: readonly SpendEntry[];
    before: ReadonlyMap<string, SpendDay>;
    campaigns: ReadonlyMap<string, Campaign>;
    source: SpendSource;
    now: Date;
  },
): Promise<void> {
  await tx
    .insert(schema.adSpendDaily)
    .values(
      changed.map((e) => ({
        campaignId: e.campaignId,
        date: e.date,
        ...figuresOf(e),
        source,
        updatedBy: actorId,
        createdAt: now,
        updatedAt: now,
      })),
    )
    .onConflictDoUpdate({
      target: [schema.adSpendDaily.campaignId, schema.adSpendDaily.date],
      set: {
        spendCents: sql`excluded.spend_cents`,
        impressions: sql`excluded.impressions`,
        clicks: sql`excluded.clicks`,
        conversations: sql`excluded.conversations`,
        source: sql`excluded.source`,
        updatedBy: sql`excluded.updated_by`,
        updatedAt: sql`excluded.updated_at`,
        version: sql`${schema.adSpendDaily.version} + 1`,
      },
    });

  for (const [campaignId, campaign] of campaigns) {
    const days = changed.filter((e) => e.campaignId === campaignId);
    if (days.length === 0) continue;
    audit.record({
      section: "marketing",
      action: days.some((d) => before.has(spendKey(d))) ? "update" : "create",
      entityType: "ad_spend",
      entityId: campaignId,
      summaryRu: summaryOf(campaign, days, before, source),
      diff: Object.fromEntries(
        days.map((d) => {
          const old = before.get(spendKey(d));
          const was = old && { ...figuresOf(old), ...(source === "api" && { source: old.source }) };
          return [d.date, { ...(was && { before: was }), after: figuresOf(d) }];
        }),
      ) satisfies AuditDiff,
    });
  }
}

function summaryOf(
  campaign: Campaign,
  days: readonly SpendEntry[],
  before: ReadonlyMap<string, SpendDay>,
  source: SpendSource,
): string {
  const what = `Расход на рекламу ${campaign.code}`;
  if (source === "manual") {
    const [day] = days;
    const old = before.get(spendKey(day!));
    const money = old
      ? `${formatMoney(old.spendCents)} → ${formatMoney(day!.spendCents)}`
      : formatMoney(day!.spendCents);
    return `${what} за ${formatDate(day!.date)}: ${money}`;
  }
  const dates = days.map((d) => d.date).sort();
  const total = days.reduce((sum, d) => sum + d.spendCents, 0);
  const old = days.flatMap((d) => before.get(spendKey(d)) ?? []);
  const byHand = source === "api" ? old.filter((d) => d.source !== "api").length : 0;
  const from = source === "api" ? "загружен сам из" : "из CSV";
  return (
    `${what} ${from} ${CHANNEL_RU[campaign.channel]}: дней ${days.length} ` +
    `(${formatDate(dates[0]!)} – ${formatDate(dates.at(-1)!)}), ${formatMoney(total)}` +
    (old.length > 0 ? `, из них заменено ${old.length}` : "") +
    (byHand > 0 ? ` (внесённых вручную или из CSV: ${byHand})` : "")
  );
}

/** The campaigns named by the entries; an unknown one refuses the save. */
async function campaignsOf(tx: DbExecutor, ids: readonly string[]): Promise<Map<string, Campaign>> {
  const unique = [...new Set(ids)];
  const rows = unique.every((id) => UUID.test(id))
    ? await tx.select().from(schema.campaigns).where(inArray(schema.campaigns.id, unique))
    : [];
  if (rows.length !== unique.length) throw new SpendError("NOT_FOUND", "No such campaign");
  return new Map(rows.map((c) => [c.id, c]));
}

/** «Внести расход»: one day of one campaign, inside the caller's `withAudit`. A closed campaign too. */
export async function saveSpendDay(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  form: SpendForm,
  seen: number | null,
  now: Date = new Date(),
): Promise<void> {
  await assertStaff(tx, actorId);
  const parsed = parseSpendForm(form, localDateOf(now));
  if (!parsed.ok) throw new SpendError("INVALID", "The spend form does not parse", { errors: parsed.errors });
  const campaigns = await campaignsOf(tx, [parsed.value.campaignId]);
  await saveDays(tx, audit, actorId, [{ ...parsed.value, seen }], campaigns, "manual", now);
}

/**
 * «Загрузить CSV»: the days the browser read from the file, all or none,
 * inside the caller's `withAudit`. Remembers which columns the file had.
 */
export async function importSpend(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  channel: CsvChannel,
  csvColumns: CsvColumns,
  entries: readonly SeenEntry[],
  now: Date = new Date(),
): Promise<{ saved: number; unchanged: number }> {
  await assertStaff(tx, actorId);
  const today = localDateOf(now);
  if (
    entries.length === 0 ||
    entries.length > MAX_IMPORT_DAYS ||
    new Set(entries.map(spendKey)).size !== entries.length ||
    !entries.every((e) => isSpendEntry(e, today))
  )
    throw new SpendError("INVALID", "The rows of the import are not valid");
  const campaigns = await campaignsOf(
    tx,
    entries.map((e) => e.campaignId),
  );
  // Meta's spend on a Google campaign would move money between the channels.
  if ([...campaigns.values()].some((c) => c.channel !== channel))
    throw new SpendError("INVALID", "A campaign of another channel");
  const result = await saveDays(tx, audit, actorId, entries, campaigns, "csv", now);
  await rememberColumns(tx, audit, actorId, channel, csvColumns, now);
  return result;
}

async function rememberColumns(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  channel: CsvChannel,
  next: CsvColumns,
  now: Date,
): Promise<void> {
  const [row] = await tx
    .select({ columns: schema.adCsvColumns.columns })
    .from(schema.adCsvColumns)
    .where(eq(schema.adCsvColumns.channel, channel));
  const diff = diffOf(row?.columns, next);
  if (Object.keys(diff).length === 0) return;
  const values = { columns: next, updatedBy: actorId, updatedAt: now };
  await tx
    .insert(schema.adCsvColumns)
    .values({ channel, ...values })
    .onConflictDoUpdate({ target: schema.adCsvColumns.channel, set: values });
  audit.record({
    section: "marketing",
    action: row ? "update" : "create",
    entityType: "ad_csv_columns",
    entityId: channel,
    summaryRu: `Колонки CSV ${CHANNEL_RU[channel]} запомнены`,
    diff,
  });
}
