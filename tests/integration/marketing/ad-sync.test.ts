import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { readMetaAdsConfig } from "@/server/ads/config";
import {
  META_ENV,
  metaAccount,
  metaFailure,
  metaPage,
  metaRead,
  metaRow,
  metaTotal,
  recorded,
} from "@/server/ads/fixtures/meta-insights";
import { MetaAdsAdapter } from "@/server/ads/meta-adapter";
import type { AdsResponse } from "@/server/ads/transport";
import { withAudit, type DbExecutor } from "@/server/audit";
import { adsSpendSyncJob } from "@/server/jobs/ads-spend";
import { saveSpendDay } from "@/server/marketing/ad-spend";
import { syncAdSpend } from "@/server/marketing/ad-sync";
import { loadSourcePerformance } from "@/server/metrics/channels";
import { dbRepositories } from "@/server/repositories/db";
import { asOwner, inWorld } from "../installer/world";

// C-20 on a real PostgreSQL, as the app role with row-level security: recorded
// answers of Meta go through the real adapter into `ad_spend_daily`. A read
// replaces typed days, a repeated one changes nothing, a failed one writes
// nothing but its reason, and the journal can name every replaced figure.

const NOW = new Date("2027-01-15T09:00:00Z");
const NEXT = new Date("2027-01-16T09:00:00Z");

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const meta = (...answers: AdsResponse[]) => {
  const { transport, asked } = recorded(...answers);
  return { platform: new MetaAdsAdapter(readMetaAdsConfig(META_ENV)!, transport), asked };
};
const sync = (tx: DbExecutor, now: Date, ...answers: AdsResponse[]) =>
  syncAdSpend(tx, meta(...answers).platform, { now });

const ownerOf = async (tx: DbExecutor) =>
  (await rows<{ id: string }>(tx, sql`select id from users where role = 'owner' and status = 'active'`))[0]!
    .id;
const campaignOf = async (tx: DbExecutor, code: string) =>
  (await rows<{ id: string }>(tx, sql`select id from campaigns where code = ${code}`))[0]!.id;

const daysOf = async (tx: DbExecutor, code: string) =>
  (
    await rows<{ date: string; cents: string; source: string; version: number }>(
      tx,
      sql`select d.date::text as date, d.spend_cents as cents, d.source, d.version
          from ad_spend_daily d join campaigns c on c.id = d.campaign_id
          where c.code = ${code} and d.date >= '2027-01-01' order by d.date`,
    )
  ).map((d) => [d.date, Number(d.cents), d.source, d.version]);

const journal = (tx: DbExecutor, entityType: string) =>
  rows<{ summary_ru: string; result: string; error_code: string | null; diff: Record<string, unknown> }>(
    tx,
    sql`select summary_ru, result, error_code, diff from audit_events
        where section = 'marketing' and entity_type = ${entityType} and actor_type = 'job' order by seq`,
  );

const type = async (
  tx: DbExecutor,
  code: string,
  date: string,
  spend: string,
  seen: number | null = null,
) => {
  const owner = await ownerOf(tx);
  const campaignId = await campaignOf(tx, code);
  await withAudit(tx, { actorType: "user", actorId: owner, actorRole: "owner", channel: "web" }, (i, a) =>
    saveSpendDay(
      i,
      a,
      owner,
      { campaignId, date, spend, impressions: "", clicks: "", conversations: "" },
      seen,
      NOW,
    ),
  );
};

const screen = async (tx: DbExecutor) => {
  const personId = await ownerOf(tx);
  return dbRepositories(tx, rowScopeOf({ role: "owner", personId })).marketing.load();
};

describe("ad spend read from Meta (C-20)", () => {
  it("replaces typed days, keeps those Meta is silent about, and a second read changes nothing", async () => {
    await inWorld(async (tx) => {
      const ledger = () =>
        rows(tx, sql`select count(*) as n, sum(amount_cents) as cents from ledger_entries`);
      const books = await ledger();
      await type(tx, "IG03", "2027-01-13", "30");
      await type(tx, "IG03", "2027-01-12", "12");
      const answer = metaRead([
        metaRow("601", "IG03 Cortinas", "2027-01-13", "35.5"),
        metaRow("602", "IG03 Reels", "2027-01-13", "4.5"),
        metaRow("601", "IG03 Cortinas", "2027-01-14", "20"),
        metaRow("603", "Sem código", "2027-01-14", "9.9"),
      ]);

      expect(await sync(tx, NOW, ...answer)).toEqual({
        from: "2026-12-18",
        to: "2027-01-14",
        changed: 2,
        leftOut: 0,
        gone: 0,
        missingCents: 0,
        // Typed for a day on which the account spent nothing.
        extraCents: 1200,
        unlinked: 1,
      });
      const expected = [
        ["2027-01-12", 1200, "manual", 1],
        ["2027-01-13", 4000, "api", 2],
        ["2027-01-14", 2000, "api", 1],
      ];
      expect(await daysOf(tx, "IG03")).toEqual(expected);
      expect(await ledger()).toEqual(books);

      const [spend] = await journal(tx, "ad_spend");
      expect(spend!.summary_ru).toBe(
        "Расход на рекламу IG03 загружен сам из Meta Ads: дней 2 (13/01/2027 – 14/01/2027), R$ 60,00, из них заменено 1 (внесённых вручную или из CSV: 1)",
      );
      expect(spend!.diff["2027-01-13"]).toEqual({
        before: { spendCents: 3000, impressions: null, clicks: null, conversations: null, source: "manual" },
        after: { spendCents: 4000, impressions: 2000, clicks: 40, conversations: 6 },
      });
      expect((await journal(tx, "campaign")).map((e) => e.summary_ru).sort()).toEqual([
        "Расход кампании Meta Ads «IG03 Cortinas» теперь считается за IG03",
        "Расход кампании Meta Ads «IG03 Reels» теперь считается за IG03",
      ]);

      expect(await sync(tx, NOW, ...answer)).toMatchObject({ changed: 0 });
      expect(await daysOf(tx, "IG03")).toEqual(expected);
      expect(await journal(tx, "ad_spend")).toHaveLength(1);
      expect(await journal(tx, "campaign")).toHaveLength(2);
      expect((await journal(tx, "ad_platform_sync")).map((e) => e.summary_ru)).toEqual([
        "Расходы Meta Ads прочитаны за 18/12/2026 – 14/01/2027: изменено дней 2, в панели больше, чем в кабинете, на R$ 12,00, кампаний без кода 1",
        "Расходы Meta Ads прочитаны за 18/12/2026 – 14/01/2027: изменено дней 0, в панели больше, чем в кабинете, на R$ 12,00, кампаний без кода 1",
      ]);

      const [status] = (await screen(tx)).adSync;
      expect(status).toMatchObject({
        channel: "meta",
        last: { readAt: NOW.toISOString(), through: "2027-01-14" },
        leftOut: 0,
        missing: null,
        extra: { spendCents: 1200, days: 1 },
        error: null,
        unlinked: [{ name: "Sem código", spendCents: 990 }],
      });
    });
  });

  it("a read that fails on its second page writes no day, and a good one clears the reason", async () => {
    await inWorld(async (tx) => {
      await type(tx, "IG03", "2027-01-14", "30");
      const first = metaPage([metaRow("601", "IG03", "2027-01-14", "35")], "C1");
      const fail = (now: Date) =>
        expect(sync(tx, now, metaAccount(), first, metaFailure(400, 190))).rejects.toMatchObject({
          code: "ACCESS_DENIED",
        });
      await fail(NOW);
      await fail(new Date(NOW.getTime() + 600_000));
      expect(await daysOf(tx, "IG03")).toEqual([["2027-01-14", 3000, "manual", 1]]);
      expect((await screen(tx)).adSync).toMatchObject([
        { last: null, error: { code: "ACCESS_DENIED", at: NOW.toISOString() }, unlinked: [] },
      ]);
      // The retry of the same failure is not journalled again.
      expect(await journal(tx, "ad_platform_sync")).toMatchObject([
        { result: "error", error_code: "ACCESS_DENIED" },
      ]);

      await sync(tx, NEXT, ...metaRead([metaRow("601", "IG03", "2027-01-14", "35")]));
      expect(await daysOf(tx, "IG03")).toEqual([["2027-01-14", 3500, "api", 2]]);
      expect((await screen(tx)).adSync).toMatchObject([
        { last: { through: "2027-01-15" }, error: null, leftOut: 0 },
      ]);
    });
  });

  it("an unreadable day stays as it was and is named; the others are saved", async () => {
    await inWorld(async (tx) => {
      await type(tx, "IG03", "2027-01-13", "30");
      const result = await sync(
        tx,
        NOW,
        ...metaRead([
          metaRow("601", "IG03", "2027-01-13", "1,5"),
          metaRow("601", "IG03", "2027-01-14", "20"),
          metaRow("604", "IG04", "2027-01-14", "100000.01"),
        ]),
      );
      expect(result).toMatchObject({ changed: 1, leftOut: 2 });
      expect(await daysOf(tx, "IG03")).toEqual([
        ["2027-01-13", 3000, "manual", 1],
        ["2027-01-14", 2000, "api", 1],
      ]);
      expect(await daysOf(tx, "IG04")).toEqual([]);
      const [entry] = await journal(tx, "ad_platform_sync");
      expect(entry).toMatchObject({ result: "error", error_code: "AD_DAYS_LEFT_OUT" });
      expect((entry!.diff.after as { leftOut: unknown[] }).leftOut).toHaveLength(2);
      expect((await screen(tx)).adSync).toMatchObject([{ leftOut: 2 }]);
    });
  });

  it("moves a campaign's money when it gets another code, so no day counts twice", async () => {
    await inWorld(async (tx) => {
      const answer = (name: string) => metaRead([metaRow("601", name, "2027-01-14", "20")]);
      await sync(tx, NOW, ...answer("IG03 Cortinas"));
      await sync(tx, NOW, ...answer("Cortinas"));
      expect(await daysOf(tx, "IG03")).toEqual([["2027-01-14", 2000, "api", 1]]);
      await sync(tx, NOW, ...answer("IG04 Cortinas"));
      expect(await daysOf(tx, "IG03")).toEqual([["2027-01-14", 0, "api", 2]]);
      expect(await daysOf(tx, "IG04")).toEqual([["2027-01-14", 2000, "api", 1]]);
      expect((await journal(tx, "campaign")).at(-1)!.summary_ru).toBe(
        "Расход кампании Meta Ads «IG04 Cortinas» теперь считается за IG04, раньше за IG03",
      );
    });
  });

  it("a day from a CSV that Meta confirms moves with the campaign's code: R$ 50 stays R$ 50", async () => {
    await inWorld(async (tx) => {
      await rows(
        tx,
        sql`insert into ad_spend_daily (campaign_id, date, spend_cents, impressions, clicks, conversations, source)
            select id, '2027-01-14', 5000, 1000, 20, 3, 'csv' from campaigns where code = 'IG03'`,
      );
      const answer = (name: string) => metaRead([metaRow("601", name, "2027-01-14", "50")]);
      expect(await sync(tx, NOW, ...answer("IG03 Cortinas"))).toMatchObject({ changed: 1 });
      expect(await daysOf(tx, "IG03")).toEqual([["2027-01-14", 5000, "api", 2]]);
      expect(await sync(tx, NOW, ...answer("IG03 Cortinas"))).toMatchObject({ changed: 0 });
      // Corrected by hand just before the campaign is renamed.
      await type(tx, "IG03", "2027-01-14", "60", 2);
      expect(await sync(tx, NOW, ...answer("IG04 Cortinas"))).toMatchObject({
        extraCents: 0,
        missingCents: 0,
      });
      expect(await daysOf(tx, "IG03")).toEqual([["2027-01-14", 0, "api", 4]]);
      expect(await daysOf(tx, "IG04")).toEqual([["2027-01-14", 5000, "api", 1]]);
    });
  });

  it("says what the account spent and no campaign shows: a deleted campaign is not lost without a word", async () => {
    await inWorld(async (tx) => {
      const result = await sync(
        tx,
        NOW,
        ...metaRead(
          [metaRow("601", "IG03", "2027-01-14", "20")],
          [metaTotal("2027-01-14", "35.5"), metaTotal("2027-01-12", "4")],
        ),
      );
      expect(result).toMatchObject({ changed: 1, missingCents: 1950, extraCents: 0 });
      expect((await screen(tx)).adSync).toMatchObject([{ missing: { spendCents: 1950, days: 2 } }]);
      expect(await journal(tx, "ad_platform_sync")).toMatchObject([
        {
          result: "error",
          error_code: "AD_SPEND_DIFFERS",
          diff: { after: { missingDates: ["2027-01-12", "2027-01-14"] } },
        },
      ]);

      // Gone from the next answer, still in the total: its saved day stays, and nothing is missing.
      const next = await sync(tx, NOW, ...metaRead([], [metaTotal("2027-01-14", "20")]));
      expect(next).toMatchObject({ changed: 0, gone: 1, missingCents: 0, extraCents: 0 });
      expect(await daysOf(tx, "IG03")).toEqual([["2027-01-14", 2000, "api", 1]]);
      expect((await screen(tx)).adSync).toMatchObject([{ gone: 1, missing: null }]);
    });
  });

  it("a typed correction is saved and the next read puts the platform's figure back, both journalled", async () => {
    await inWorld(async (tx) => {
      const answer = metaRead([metaRow("601", "IG03", "2027-01-14", "20")]);
      await sync(tx, NOW, ...answer);
      await type(tx, "IG03", "2027-01-14", "25", 1);
      expect(await daysOf(tx, "IG03")).toEqual([["2027-01-14", 2500, "manual", 2]]);
      await sync(tx, NOW, ...answer);
      expect(await daysOf(tx, "IG03")).toEqual([["2027-01-14", 2000, "api", 3]]);
      expect((await journal(tx, "ad_spend")).at(-1)!.diff["2027-01-14"]).toMatchObject({
        before: { spendCents: 2500, source: "manual" },
      });
    });
  });

  it("days without delivery after a clean read do not make a channel's spend look late", async () => {
    await inWorld(async (tx) => {
      await sync(tx, NOW, ...metaRead([metaRow("601", "IG03", "2027-01-10", "20")]));
      const through = async () => {
        const personId = await ownerOf(tx);
        return tx.transaction(async (inner) => {
          await setRowScope(inner, rowScopeOf({ role: "owner", personId }));
          const found = await loadSourcePerformance(inner, { from: "2027-01-09", to: "2027-01-15" });
          return found.find((r) => r.source === "ig_ads")!.spendThrough;
        });
      };
      expect(await through()).toBe("2027-01-14");
      // Spend the panel lacks, of a campaign without a code or a deleted one: the channel is not complete.
      await sync(
        tx,
        NOW,
        ...metaRead(
          [metaRow("601", "IG03", "2027-01-10", "20")],
          [metaTotal("2027-01-10", "20"), metaTotal("2027-01-13", "7")],
        ),
      );
      expect(await through()).toBe("2027-01-10");
      await sync(
        tx,
        NOW,
        ...metaRead([
          metaRow("601", "IG03", "2027-01-10", "20"),
          metaRow("603", "Sem código", "2027-01-12", "5"),
        ]),
      );
      expect(await through()).toBe("2027-01-10");
    });
  });

  it("the job writes nothing while Meta is not connected, and clears the state when it is disconnected", async () => {
    await inWorld(async (tx) => {
      const run = (job: ReturnType<typeof adsSpendSyncJob>) =>
        job.run({ db: tx as never, data: {}, attempt: 1, signal: new AbortController().signal });
      const before = await rows(tx, sql`select count(*) as n from ad_spend_daily`);
      await run(adsSpendSyncJob(() => null));
      expect(await rows(tx, sql`select count(*) as n from ad_spend_daily`)).toEqual(before);
      expect(await rows(tx, sql`select channel from ad_platform_sync`)).toEqual([]);

      const half = adsSpendSyncJob(() => {
        readMetaAdsConfig({ ...META_ENV, META_ACCESS_TOKEN: "" });
        return null;
      });
      await expect(run(half)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
      expect((await screen(tx)).adSync).toMatchObject([{ error: { code: "CONFIG_INVALID" } }]);
      await run(adsSpendSyncJob(() => null));
      expect((await screen(tx)).adSync).toEqual([]);
    });
  });

  it("only the server writes the links and the state; an installer, a contractor and the accountant read none", async () => {
    await inWorld(async (tx, w) => {
      await sync(tx, NOW, ...metaRead([metaRow("601", "IG03", "2027-01-14", "20")]));
      const as = async (
        role: "owner" | "manager" | "contractor" | "accountant" | "installer",
        id: string,
      ) => {
        const read = await tx.transaction(async (inner) => {
          await setRowScope(inner, rowScopeOf({ role, personId: id }));
          const links = await inner.execute(sql`select id from ad_platform_campaigns`);
          const state = await inner.execute(sql`select channel from ad_platform_sync`);
          // Row-level security leaves no row to change; a delete is not allowed at all.
          const changed = await inner.execute(sql`update ad_platform_campaigns set name = 'x'`);
          return [links.rows.length, state.rows.length, changed.rowCount];
        });
        return read;
      };
      expect(await as("owner", await ownerOf(tx))).toEqual([1, 1, 0]);
      expect(await as("manager", w.installerA)).toEqual([1, 1, 0]);
      for (const role of ["contractor", "accountant", "installer"] as const)
        expect(await as(role, w.installerA), role).toEqual([0, 0, 0]);
      await expect(
        tx.transaction((inner) => inner.execute(sql`delete from ad_platform_campaigns`)),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
    });
  });
});
