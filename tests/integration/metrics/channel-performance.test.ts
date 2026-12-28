import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { campaignChannels, sourceOfCampaign } from "@/features/marketing/campaign-logic";
import { cacCents, marginToCac } from "@/features/metrics/logic";
import { rowScopeOf, setRowScope, withRowScope } from "@/server/access/rows";
import { queryMetrics } from "@/server/reporting/metrics";
import { loadMetricsData } from "@/server/repositories/db/metrics";
import { inWorld } from "../installer/world";
import { inside, NOW, personOf, rows, WEEK, week, weekMargins } from "./week";

// C-07 on a real PostgreSQL, as the app role with row-level security: the week of `week.ts`, its totals
// worked out by hand. The screen and `query_metrics` read one view, so both must give these figures.

describe("CAC per channel (C-07)", () => {
  it("query_metrics gives the totals worked out by hand, over all channels, per channel and per campaign", async () => {
    await inWorld(async (tx) => {
      await week(tx);
      for (const role of ["owner", "manager"] as const) {
        const person = await personOf(tx, role);
        const ask = (metric: string, groupBy?: "channel" | "campaign" | "city" | "day") =>
          queryMetrics(inside(tx), person, { metric, period: WEEK, groupBy }, NOW);
        const groups = async (metric: string, groupBy: "channel" | "campaign") =>
          Object.fromEntries((await ask(metric, groupBy)).groups!.map((g) => [g.group, g.value]));

        expect(await ask("ad_spend")).toMatchObject({ value: 20_001, unit: "cents" });
        expect(await groups("ad_spend", "channel")).toEqual({
          ig_ads: 15_000,
          google_ads: 3_000,
          google_maps: 0,
          other: 2_001,
        });

        expect(await ask("cac")).toMatchObject({
          value: 4_000,
          counts: { value: 20_001, per: 5 },
          n: 5,
          fewData: true,
        });
        // Spend entered as zero is R$ 0; none entered, or no order paid, is not known.
        expect(await groups("cac", "channel")).toEqual({
          ig_ads: 5_000,
          google_ads: null,
          google_maps: 0,
          other: null,
          referral: null,
        });
        expect(await groups("cac", "campaign")).toEqual({
          "": null,
          TSA01: 7_500,
          TSB01: null,
          TSC01: null,
          TSD01: null,
        });

        expect(await ask("roas")).toMatchObject({
          value: 11.5,
          counts: { value: 230_000, per: 20_001 },
          n: 5,
          fewData: true,
          unit: "ratio",
        });
        expect(await groups("roas", "channel")).toMatchObject({ ig_ads: 6.7, google_ads: 0, referral: null });
        expect(await groups("roas", "campaign")).toMatchObject({ TSA01: 5, "": null });

        // The same orders and money as the metrics over `v_orders`.
        expect(await ask("orders_paid")).toMatchObject({ value: 5 });
        expect(await ask("revenue")).toMatchObject({ value: 230_000 });

        // A campaign of every city belongs to no city; a metric over leads has no channel.
        await expect(ask("cac", "city")).rejects.toMatchObject({ code: "INVALID" });
        await expect(ask("leads", "channel")).rejects.toMatchObject({ code: "INVALID" });
      }
    });
  });

  it("Metrics shows the same figures, the last day with spend, and the margin to the owner only", async () => {
    await inWorld(async (tx) => {
      const orders = await week(tx);
      await rows(
        tx,
        sql`insert into sprints (name, starts_on, ends_on) values ('Teste C-07', '2027-03-10', '2027-05-09')`,
      );
      await weekMargins(tx, orders);

      const load = async (role: "owner" | "manager") => {
        const personId = await personOf(tx, role);
        return withRowScope(tx, rowScopeOf({ role, personId }), (sp) =>
          loadMetricsData(sp, NOW, { margin: role === "owner" }),
        );
      };
      const owner = await load("owner");
      expect(
        owner.channels.map((c) => [
          c.channel,
          c.spendCents,
          c.spendLate,
          c.leads,
          c.agreed,
          c.paid,
          c.revenueCents,
          cacCents(c),
        ]),
      ).toEqual([
        // Four leads of 10/03: three orders paid in the week, one paid the evening before it.
        ["metaWhatsapp", 15_000, "2027-03-12", 4, 4, 3, 100_000, 5_000],
        ["instagramBot", null, null, 0, 0, 0, 0, null],
        ["googleAds", 3_000, "2027-03-11", 0, 0, 0, 0, null],
        ["googleMaps", 0, "2027-03-10", 0, 0, 1, 70_000, 0],
        ["referrals", null, null, 1, 1, 1, 60_000, null],
        ["aiAssistants", null, null, 0, 0, 0, 0, null],
        ["partnersB2b", null, null, 0, 0, 0, 0, null],
        ["other", 2_001, "2027-03-10", 0, 0, 0, 0, null],
      ]);

      const unit = owner.unitEconomics;
      expect(unit).toMatchObject({
        paidOrders: 5,
        avgTicketCents: 46_000,
        margin: {
          orders: 2,
          revenueCents: 37_500,
          installerCents: 15_000,
          consumablesCents: 1_500,
          travelCents: 1_500,
          taxCents: 563,
          marginCents: 18_938,
        },
        blended: { spendCents: 20_001, paid: 5, spendLate: "2027-03-10" },
      });
      expect(unit.channels.map((c) => [c.channel, cacCents(c)])).toEqual([
        ["metaWhatsapp", 5_000],
        ["googleAds", null],
        ["googleMaps", 0],
        ["other", null],
      ]);
      expect(cacCents(unit.blended)).toBe(4_000);
      // 189,38 ÷ 50,00
      expect(marginToCac(18_938, unit.channels[0]!)).toBeCloseTo(3.7876, 4);

      const manager = await load("manager");
      expect(manager.channels).toEqual(owner.channels);
      expect(manager.unitEconomics).toEqual({ ...unit, margin: "hidden" });
    });
  });

  it("a campaign's spend falls under the lead source its links give", async () => {
    await inWorld(async (tx) => {
      await week(tx);
      await setRowScope(tx, rowScopeOf({ role: "owner", personId: await personOf(tx, "owner") }));
      const { rows: found } = await tx.execute<{ campaign: string; channel: string }>(
        sql`select distinct c.channel::text as campaign, v.channel from reporting.v_channel_performance v
            join campaigns c on c.code = v.campaign_code where v.spend_cents is not null`,
      );
      expect(Object.fromEntries(found.map((r) => [r.campaign, r.channel]))).toEqual(
        Object.fromEntries(campaignChannels.map((c) => [c, sourceOfCampaign(c)])),
      );
    });
  });
});
