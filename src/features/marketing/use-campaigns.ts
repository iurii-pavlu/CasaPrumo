"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  createCampaignAction,
  importSpendAction,
  savedSpendAction,
  saveSpendAction,
  setCampaignActiveAction,
} from "./actions";
import type { CsvColumns } from "./ad-csv";
import {
  applySpend,
  parseSpendForm,
  spendKey,
  type CsvChannel,
  type SpendDay,
  type SpendEntry,
  type SpendForm,
  type SpendFormErrors,
} from "./ad-spend";
import {
  parseCampaignForm,
  type CampaignForm,
  type CampaignFormErrors,
  type CampaignRow,
} from "./campaign-logic";
import type { MarketingData } from "./data";
import type { CityId } from "@/demo/types";
import { localDateOf } from "@/lib/dates";

export interface Campaigns {
  rows: readonly CampaignRow[];
  /** Null when the campaign was created; else the fields to correct ({} for a refusal shown as a toast). */
  create: (form: CampaignForm) => Promise<CampaignFormErrors | null>;
  setActive: (campaign: CampaignRow, active: boolean) => Promise<void>;
  /** The latest days of spend, newest first (C-04). */
  days: readonly SpendDay[];
  /** Saves one day; `seen` is the version the form showed, null for a day without spend. */
  saveSpend: (form: SpendForm, seen: number | null) => Promise<SaveSpendOutcome>;
  /** What is saved for the days of a file; null after a refusal shown as a toast. */
  savedDays: (entries: readonly SpendEntry[]) => Promise<SpendDay[] | null>;
  /** Saves the days of a file, all or none; `stale`: some changed since `saved` was read. */
  importSpend: (
    channel: CsvChannel,
    columns: CsvColumns,
    entries: readonly SpendEntry[],
    saved: readonly SpendDay[],
  ) => Promise<"saved" | "stale" | "failed">;
  /** The columns of each platform's last file. */
  csvColumns: MarketingData["csvColumns"];
}

export type SaveSpendOutcome =
  | { status: "saved" | "failed" }
  | { status: "invalid"; errors: SpendFormErrors }
  /** Somebody else saved the day first; `current` is how it is now. */
  | { status: "stale"; current: SpendDay | null };

/**
 * The campaigns of the screen (C-01). With the database every change is saved
 * on the server and the list reloads from it; in the demo the changes stay on
 * this page until it is reloaded.
 */
export function useCampaigns(data: MarketingData): Campaigns {
  const t = useTranslations("marketing.campaigns");
  const router = useRouter();
  const [demoRows, setDemoRows] = useState(data.campaigns);
  const [demoDays, setDemoDays] = useState(data.spendDays);
  const [demoColumns, setDemoColumns] = useState(data.csvColumns);
  const rows = data.onServer ? data.campaigns : demoRows;
  const days = data.onServer ? data.spendDays : demoDays;

  const fail = (status: string) => {
    const known = (["not_found", "forbidden", "signed_out", "network"] as const).find((s) => s === status);
    toast.error(t(`failed.${known ?? "error"}`));
    // The request may or may not have reached the server, or the row is gone: show what is there.
    if (known === "network" || known === "not_found") router.refresh();
  };

  const create: Campaigns["create"] = async (form) => {
    const parsed = parseCampaignForm(form);
    if (!parsed.ok) return parsed.errors;
    const { code, name, channel, citySlug, contractorId } = parsed.value;
    if (rows.some((c) => c.code === code)) return { code: "taken" };
    const result = await createCampaignAction(form).catch(() => ({ status: "network" as const }));
    if (result.status === "invalid") return result.errors;
    if (result.status !== "ok" && result.status !== "demo") {
      fail(result.status);
      return {};
    }
    if (result.status === "demo")
      setDemoRows((list) => [
        ...list,
        {
          id: code,
          code,
          name,
          channel,
          cityId: citySlug as CityId | null,
          contractorId,
          active: true,
          leads: 0,
          spendCents: null,
          lastSpend: null,
        },
      ]);
    else router.refresh();
    toast(t("created", { code }));
    return null;
  };

  const setActive: Campaigns["setActive"] = async (campaign, active) => {
    const result = await setCampaignActiveAction(campaign.id, active).catch(() => ({
      status: "network" as const,
    }));
    if (result.status === "demo")
      setDemoRows((list) => list.map((c) => (c.id === campaign.id ? { ...c, active } : c)));
    // «unchanged»: another device was first; the reload shows it.
    else if (result.status !== "ok" && result.status !== "unchanged") {
      fail(result.status);
      return;
    } else router.refresh();
    toast(t(active ? "reopened" : "closed", { code: campaign.code }));
  };

  const keepInDemo = (entries: readonly SpendEntry[], source: SpendDay["source"]) => {
    const next = applySpend(demoRows, demoDays, entries, source, new Date());
    setDemoRows(next.rows);
    setDemoDays(next.days);
  };

  const saveSpend: Campaigns["saveSpend"] = async (form, seen) => {
    const parsed = parseSpendForm(form, localDateOf(new Date()));
    if (!parsed.ok) return { status: "invalid", errors: parsed.errors };
    const result = await saveSpendAction(form, seen).catch(() => ({ status: "network" as const }));
    if (result.status === "invalid" || result.status === "stale") return result;
    if (result.status === "unchanged") toast(t("spend.unchanged"));
    else if (result.status === "ok" || result.status === "demo") {
      if (result.status === "ok") router.refresh();
      else keepInDemo([parsed.value], "manual");
      toast(t("spend.saved", { code: rows.find((c) => c.id === form.campaignId)?.code ?? "" }));
    } else {
      fail(result.status);
      return { status: "failed" };
    }
    return { status: "saved" };
  };

  const savedDays: Campaigns["savedDays"] = async (entries) => {
    const result = await savedSpendAction(
      entries.map(({ campaignId, date }) => ({ campaignId, date })),
    ).catch(() => ({ status: "network" as const }));
    if (result.status === "ok") return result.days;
    if (result.status === "demo") {
      const wanted = new Set(entries.map(spendKey));
      return demoDays.filter((d) => wanted.has(spendKey(d)));
    }
    fail(result.status);
    return null;
  };

  const importSpend: Campaigns["importSpend"] = async (channel, columns, entries, saved) => {
    const versions = new Map(saved.map((d) => [spendKey(d), d.version]));
    const result = await importSpendAction(
      channel,
      columns,
      entries.map((e) => ({ ...e, seen: versions.get(spendKey(e)) ?? null })),
    ).catch(() => ({ status: "network" as const }));
    if (result.status === "stale") return "stale";
    if (result.status === "ok") {
      router.refresh();
      toast(t("import.done", { days: result.saved }));
    } else if (result.status === "demo") {
      keepInDemo(entries, "csv");
      setDemoColumns((c) => ({ ...c, [channel]: columns }));
      toast(t("import.done", { days: entries.length }));
    } else if (result.status === "unchanged") toast(t("import.unchanged"));
    else {
      fail(result.status);
      return "failed";
    }
    return "saved";
  };

  return {
    rows,
    create,
    setActive,
    days,
    saveSpend,
    savedDays,
    importSpend,
    csvColumns: data.onServer ? data.csvColumns : demoColumns,
  };
}
