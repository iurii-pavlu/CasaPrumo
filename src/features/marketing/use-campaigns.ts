"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { createCampaignAction, setCampaignActiveAction } from "./actions";
import {
  parseCampaignForm,
  type CampaignForm,
  type CampaignFormErrors,
  type CampaignRow,
} from "./campaign-logic";
import type { MarketingData } from "./data";
import type { CityId } from "@/demo/types";

export interface Campaigns {
  rows: readonly CampaignRow[];
  /** Null when the campaign was created; else the fields to correct ({} for a refusal shown as a toast). */
  create: (form: CampaignForm) => Promise<CampaignFormErrors | null>;
  setActive: (campaign: CampaignRow, active: boolean) => Promise<void>;
}

/**
 * The campaigns of the screen (C-01). With the database every change is saved
 * on the server and the list reloads from it; in the demo the changes stay on
 * this page until it is reloaded.
 */
export function useCampaigns(data: MarketingData): Campaigns {
  const t = useTranslations("marketing.campaigns");
  const router = useRouter();
  const [demoRows, setDemoRows] = useState(data.campaigns);
  const rows = data.onServer ? data.campaigns : demoRows;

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
          spendCents: 0,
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

  return { rows, create, setActive };
}
