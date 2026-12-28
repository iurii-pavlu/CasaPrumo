import { describe, expect, it } from "vitest";
import { company } from "@/demo/company";
import { weekTasks } from "@/demo/goals-week";
import { campaigns, channelWeeks, type Campaign } from "@/demo/marketing";
import { socialPosts } from "@/demo/social";
import { channelRows } from "@/features/marketing/logic";
import { roles } from "@/lib/permissions";
import { panelRange, panelReportFileName, parsePanelPeriod } from "./data";
import {
  contractorPanelFor,
  contractorPostsFor,
  contractorReportCsv,
  contractorReportFileName,
  contractorWork,
  demoViewer,
  panelContractorIds,
  panelCsvColumns,
  panelInCity,
  panelKpis,
  toPanelCampaign,
  type PanelCampaignFigures,
} from "./panel";

const me = demoViewer("contractor");
const content = demoViewer("contractor", "contractor-content");

/** Another contractor's campaign, to prove the panel never shows it. */
const otherCampaign: Campaign = {
  code: "TT01",
  name: "Outro prestador · TikTok",
  channel: "meta",
  cityId: "blumenau",
  status: "active",
  contractorId: "contractor-content",
  spendCents: 50_000,
  leads: 9,
  quotes: 4,
  orders: 3,
  revenueCents: 300_000,
};

const labels = {
  column: (id: string) => id,
  channel: (id: string) => id,
  city: (id: string | null) => id ?? "every",
  status: (s: string) => s,
  total: "Total",
};

describe("campaign seed", () => {
  it("adds up to the Meta and Google Ads rows of Marketing in each city", () => {
    for (const city of ["blumenau", "balneario-camboriu"] as const) {
      for (const row of channelRows(channelWeeks, city).filter((r) => r.spendCents !== null)) {
        const own = campaigns.filter((c) => c.cityId === city && c.channel === row.channel);
        const sum = (pick: (c: Campaign) => number) => own.reduce((n, c) => n + pick(c), 0);
        const key = `${city}:${row.channel}`;
        expect(
          sum((c) => c.spendCents),
          key,
        ).toBe(row.spendCents);
        expect(
          sum((c) => c.leads),
          key,
        ).toBe(row.leads);
        expect(
          sum((c) => c.quotes),
          key,
        ).toBe(row.quotes);
        expect(
          sum((c) => c.orders),
          key,
        ).toBe(row.orders);
        expect(
          sum((c) => c.revenueCents),
          key,
        ).toBe(row.revenueCents);
      }
    }
  });
});

describe("contractor panel (S-25)", () => {
  it("shows the demo contractor their own campaigns, figures and tasks", () => {
    const panel = contractorPanelFor(me, me.personId, "all")!;
    expect(me.personId).toBe("contractor-ads");
    expect(panel.campaigns.map((c) => c.code)).toEqual(["IG03", "IG02", "GA01", "IG04", "GA02"]);
    expect(panel.kpis).toEqual({
      spendCents: 60_000,
      leads: 10,
      quotes: 2,
      orders: 2,
      revenueCents: 196_000,
      cacCents: 30_000,
      roas: 3.3,
    });
    expect(panel.period).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    expect(panel.tasks.map((t) => t.id)).toEqual(["t6", "t7"]);
  });

  it("follows the city tabs", () => {
    const blu = contractorPanelFor(me, me.personId, "blumenau")!;
    expect(blu.campaigns.map((c) => c.code)).toEqual(["IG03", "IG02", "GA01"]);
    expect(blu.kpis).toMatchObject({ spendCents: 30_000, leads: 7, orders: 1, cacCents: 30_000, roas: 3.3 });
    expect(contractorPanelFor(me, me.personId, "itajai")!.campaigns).toEqual([]);
    expect(contractorPanelFor(me, me.personId, "itajai")!.kpis).toMatchObject({ cacCents: null, roas: null });
  });

  it("never gives a contractor another contractor's panel or campaigns", () => {
    const sources = { campaigns: [...campaigns, otherCampaign], tasks: weekTasks };
    expect(contractorPanelFor(me, "contractor-content", "all", sources)).toBeNull();
    const own = contractorPanelFor(me, me.personId, "all", sources)!;
    expect(own.campaigns.map((c) => c.code)).not.toContain("TT01");
    expect(own.kpis.spendCents).toBe(60_000);
  });

  it("gives manager, installer and accountant no panel at all", () => {
    for (const role of ["manager", "installer", "accountant"] as const) {
      const viewer = demoViewer(role);
      expect(contractorPanelFor(viewer, "contractor-ads", "all"), role).toBeNull();
      expect(panelContractorIds(viewer), role).toEqual([]);
    }
  });

  it("lets the owner preview any contractor's panel", () => {
    const owner = demoViewer("owner");
    expect(panelContractorIds(owner)).toEqual(["contractor-ads", "contractor-content"]);
    expect(contractorPanelFor(owner, "contractor-ads", "all")!.kpis.spendCents).toBe(60_000);
    expect(panelContractorIds(me)).toEqual(["contractor-ads"]);
    expect(panelContractorIds(content)).toEqual(["contractor-content"]);
  });

  it("gives the content contractor own posts and tasks, and no campaigns (A-34b)", () => {
    expect(contractorWork("contractor-content")).toEqual(["content"]);
    expect(contractorWork("contractor-ads")).toEqual(["ads"]);
    const posts = contractorPostsFor(content, "contractor-content", socialPosts, company.today)!;
    expect(posts).toEqual({
      published: 1,
      scheduled: 3,
      drafts: 1,
      views: 1_340,
      reach: null,
      upcoming: expect.any(Array),
    });
    expect(posts.upcoming.map((p) => p.id)).toEqual(["p-12", "p-13", "p-15", "p-17"]);
    for (const p of posts.upcoming)
      expect(Object.keys(p).sort()).toEqual(["at", "id", "network", "status", "title"]);
    const panel = contractorPanelFor(content, "contractor-content", "all")!;
    expect(panel.campaigns).toEqual([]);
    expect(panel.tasks.map((t) => t.id)).toEqual(["t8"]);
  });

  it("keeps one contractor's posts from the other and from other roles", () => {
    expect(contractorPostsFor(me, "contractor-content", socialPosts, company.today)).toBeNull();
    expect(contractorPostsFor(content, "contractor-ads", socialPosts, company.today)).toBeNull();
    expect(contractorPanelFor(content, "contractor-ads", "all")).toBeNull();
    for (const role of ["manager", "installer", "accountant"] as const)
      expect(
        contractorPostsFor(demoViewer(role), "contractor-content", socialPosts, company.today),
        role,
      ).toBeNull();
    const owner = contractorPostsFor(demoViewer("owner"), "contractor-content", socialPosts, company.today)!;
    expect(owner.published).toBe(1);
    expect(contractorPostsFor(me, "contractor-ads", socialPosts, company.today)!.published).toBe(0);
  });

  it("carries no client, company finance or other people's data", () => {
    const panel = contractorPanelFor(me, me.personId, "all")!;
    expect(Object.keys(panel).sort()).toEqual(["campaigns", "contractorId", "kpis", "period", "tasks"]);
    for (const c of panel.campaigns) {
      expect(Object.keys(c).sort()).toEqual(
        [
          "cacCents",
          "channel",
          "cityId",
          "code",
          "costPerLeadCents",
          "leads",
          "name",
          "orders",
          "quotes",
          "revenueCents",
          "roas",
          "spendCents",
          "status",
        ].sort(),
      );
    }
    const text = JSON.stringify(panel);
    for (const name of ["Marcos", "Patrícia", "Beatriz", "Fernanda", "Rafael", "+55", "installer-1", "owner"])
      expect(text, name).not.toContain(name);
    expect(panel.tasks.every((t) => t.assigneeId === "contractor-ads")).toBe(true);
  });

  it("gives every role a defined answer", () => {
    for (const role of roles) {
      const panel = contractorPanelFor(demoViewer(role), "contractor-ads", "all");
      expect(panel !== null, role).toBe(role === "owner" || role === "contractor");
    }
  });
});

/** A campaign as the server reads it (C-15). */
const real: PanelCampaignFigures = {
  code: "IG09",
  name: "Teste",
  channel: "meta",
  cityId: "blumenau",
  status: "active",
  spendCents: 30_000,
  leads: 4,
  quotes: 2,
  orders: 2,
  revenueCents: 90_000,
};

describe("figures of the database (C-15)", () => {
  it("does not know a CAC without spend entered, and takes a zero as zero", () => {
    expect(toPanelCampaign(real)).toMatchObject({ costPerLeadCents: 7_500, cacCents: 15_000, roas: 3 });
    expect(toPanelCampaign({ ...real, spendCents: null })).toMatchObject({
      costPerLeadCents: null,
      cacCents: null,
      roas: null,
    });
    expect(toPanelCampaign({ ...real, spendCents: 0 })).toMatchObject({ cacCents: 0, roas: null });
    const rows = [toPanelCampaign(real), toPanelCampaign({ ...real, code: "IG10", spendCents: null })];
    expect(panelKpis(rows)).toMatchObject({ spendCents: 30_000, orders: 4, cacCents: 7_500, roas: 6 });
    expect(panelKpis(rows.slice(1)).spendCents).toBeNull();
  });

  it("shows a campaign of every city under each city tab", () => {
    const rows = [
      toPanelCampaign(real),
      toPanelCampaign({ ...real, code: "GA09", cityId: null }),
      toPanelCampaign({ ...real, code: "IG08", cityId: "balneario-camboriu" }),
    ];
    const panel = { ...contractorPanelFor(me, me.personId, "all")!, campaigns: rows, kpis: panelKpis(rows) };
    const codes = (city: Parameters<typeof panelInCity>[1]) =>
      panelInCity(panel, city).campaigns.map((c) => c.code);
    expect(codes("all")).toEqual(["IG09", "GA09", "IG08"]);
    expect(codes("blumenau")).toEqual(["IG09", "GA09"]);
    expect(codes("itajai")).toEqual(["GA09"]);
    expect(panelInCity(panel, "blumenau").kpis.spendCents).toBe(60_000);
  });

  it("counts the period's days up to today, both included", () => {
    expect(panelRange("7", "2027-03-03")).toEqual({ from: "2027-02-25", to: "2027-03-03" });
    expect(panelRange("30", "2027-01-15")).toEqual({ from: "2026-12-17", to: "2027-01-15" });
    expect(parsePanelPeriod(null)).toBe("7");
    expect(parsePanelPeriod("30")).toBe("30");
    expect(parsePanelPeriod("365")).toBeNull();
    expect(panelReportFileName(panelRange("7", "2027-03-03"), "blumenau")).toBe(
      "casa-prumo-contractor-2027-02-25-2027-03-03-blumenau.csv",
    );
  });
});

describe("contractor report CSV", () => {
  it("lists the panel's campaigns and the totals, money as plain decimals", () => {
    const panel = contractorPanelFor(me, me.personId, "all")!;
    const lines = contractorReportCsv(panel, labels).replace(/^﻿/, "").trimEnd().split("\r\n");
    expect(lines[0]).toBe(panelCsvColumns.join(";"));
    expect(lines).toHaveLength(1 + panel.campaigns.length + 1);
    expect(lines[1]).toBe("IG03;Cortineiro embutido · Reels;meta;blumenau;active;120,00;3;1;1;980,00");
    expect(lines.at(-1)).toBe("Total;;;;;600,00;10;2;2;1960,00");
    expect(contractorReportFileName(panel, "all")).toBe(
      "casa-prumo-contractor-contractor-ads-2026-11-30-2026-12-06-all.csv",
    );
  });

  it("leaves a spend nobody entered empty, not zero", () => {
    const panel = contractorPanelFor(me, me.personId, "all")!;
    const rows = [toPanelCampaign({ ...real, cityId: null, status: "closed", spendCents: null })];
    const csv = contractorReportCsv({ ...panel, campaigns: rows, kpis: panelKpis(rows) }, labels);
    expect(csv).toContain("IG09;Teste;meta;every;closed;;4;2;2;900,00");
    expect(csv).toContain("Total;;;;;;4;2;2;900,00");
  });
});
