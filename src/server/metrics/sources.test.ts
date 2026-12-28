import { describe, expect, it } from "vitest";
import type { DataSource } from "@/features/metrics/data";
import { dataSourceIds } from "@/features/metrics/data";
import { dataSourcesOf, type SourceFacts } from "./sources";

const NOW = new Date("2027-01-16T15:00:00Z"); // 12:00 in São Paulo
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const facts = (change: Partial<SourceFacts> = {}): SourceFacts => ({
  now: NOW,
  testDeployment: false,
  pixTest: false,
  spend: [],
  running: new Set(),
  lastLeadAt: null,
  pixReconciledAt: hoursAgo(0.1),
  calculatedAt: hoursAgo(0.1),
  ...change,
});
const line = (id: DataSource["id"], change?: Partial<SourceFacts>) =>
  dataSourcesOf(facts(change)).find((s) => s.id === id)!;
const spend = (savedAt: Date, date: string, source: "manual" | "csv" = "manual") => [
  { channel: "meta" as const, last: { savedAt: savedAt.toISOString(), date, source } },
];

describe("freshness of the sources (C-13)", () => {
  it("has every source once, in the screen's order", () => {
    expect(dataSourcesOf(facts()).map((s) => s.id)).toEqual(dataSourceIds);
  });

  it("warns about a job's source after 26 hours, or when it never went well", () => {
    for (const [id, key] of [
      ["pix", "pixReconciledAt"],
      ["panel", "calculatedAt"],
    ] as const) {
      expect(line(id, { [key]: hoursAgo(26) })).toMatchObject({ status: "ok", note: "synced" });
      expect(line(id, { [key]: hoursAgo(26.01) })).toMatchObject({ status: "stale", note: "synced" });
      expect(line(id, { [key]: null })).toEqual({ id, status: "stale", note: "never" });
    }
  });

  it("says plainly that no job runs on the test site, whatever ran before, and that Pix is a stand-in", () => {
    const test = { testDeployment: true, pixReconciledAt: hoursAgo(1), calculatedAt: hoursAgo(1) };
    expect(line("panel", test)).toEqual({ id: "panel", status: "waiting", note: "noJobs" });
    expect(line("pix", test)).toEqual({ id: "pix", status: "waiting", note: "noJobs" });
    expect(line("pix", { pixTest: true })).toEqual({ id: "pix", status: "waiting", note: "testMode" });
  });

  it("warns about ad spend only while a campaign of the channel runs", () => {
    const running = new Set(["meta"] as const);
    expect(line("meta")).toEqual({ id: "meta", status: "waiting", note: "noSpend" });
    expect(line("meta", { running })).toEqual({ id: "meta", status: "stale", note: "runningNoSpend" });
    expect(line("googleAds", { running })).toMatchObject({ status: "waiting" });

    const fresh = spend(hoursAgo(3), "2027-01-15");
    expect(line("meta", { running, spend: fresh })).toEqual({
      id: "meta",
      status: "manual",
      note: "typed",
      at: hoursAgo(3).toISOString(),
      through: "2027-01-15",
    });
    const old = spend(hoursAgo(30), "2027-01-15", "csv");
    expect(line("meta", { running, spend: old })).toMatchObject({ status: "stale", note: "csv" });
    // Entered today, but only for days before yesterday.
    expect(line("meta", { running, spend: spend(hoursAgo(1), "2027-01-14") }).status).toBe("stale");
    expect(line("meta", { spend: old }).status).toBe("manual");
  });

  it("shows leads as typed by hand, with the last one and never a warning", () => {
    expect(line("whatsapp", { lastLeadAt: hoursAgo(200) })).toEqual({
      id: "whatsapp",
      status: "manual",
      note: "leads",
      at: hoursAgo(200).toISOString(),
    });
    expect(line("whatsapp")).toMatchObject({ status: "manual", note: "noLeads", at: null });
  });
});
