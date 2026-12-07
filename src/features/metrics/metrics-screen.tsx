"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { AlertsCard, ChannelsCard, FunnelCard, LeadingCard } from "./main-blocks";
import { OmtmCard } from "./omtm-card";

const tabIds = ["funnel", "channels", "unit", "alerts", "experiments"] as const;
type TabId = (typeof tabIds)[number];
const periods = ["today", "days7", "sprint", "days30", "custom"] as const;

/** Metrics (S-17, docs/mockups/Metrics.dc.html). A-16 builds the main tab; A-17 the rest. */
export function MetricsScreen() {
  const t = useTranslations("metrics");
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const tabParam = params.get("tab");
  const tab: TabId = (tabIds as readonly string[]).includes(tabParam ?? "") ? (tabParam as TabId) : "funnel";
  const setTab = (next: string) => {
    const sp = new URLSearchParams(params);
    if (next === "funnel") sp.delete("tab");
    else sp.set("tab", next);
    const qs = sp.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  return (
    <Tabs value={tab} onValueChange={setTab} className="gap-4">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="overflow-x-auto">
          <TabsList>
            {tabIds.map((id) => (
              <TabsTrigger key={id} value={id}>
                {t(`tabs.${id}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <div role="group" aria-label={t("period.label")} className="flex gap-1 overflow-x-auto text-sm">
          {periods.map((p) => {
            const active = p === "days7";
            return (
              <button
                key={p}
                type="button"
                aria-pressed={active}
                disabled={!active}
                title={active ? undefined : t("period.onlyDemo")}
                className={cn(
                  "min-h-9 rounded-full px-3 whitespace-nowrap",
                  active ? "bg-ink font-semibold text-white" : "text-ink-soft disabled:opacity-60",
                )}
              >
                {t(`period.${p}`)}
              </button>
            );
          })}
        </div>
      </div>

      <TabsContent value="funnel">
        <ScreenState
          skeleton={
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_420px]">
              <SkeletonBlock className="h-96" />
              <SkeletonBlock className="h-96" />
            </div>
          }
          empty={{ text: t("empty") }}
          errorText={t("error")}
        >
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_420px]">
            <OmtmCard />
            <AlertsCard onCreateExperiment={() => setTab("experiments")} />
            <FunnelCard />
            <LeadingCard />
            <div className="lg:col-span-2">
              <ChannelsCard />
            </div>
          </div>
        </ScreenState>
      </TabsContent>

      {tabIds
        .filter((id) => id !== "funnel")
        .map((id) => (
          <TabsContent key={id} value={id}>
            <Card className="items-start gap-2 p-4" data-testid={`metrics-tab-${id}`}>
              <h2 className="text-base font-semibold">{t(`tabs.${id}`)}</h2>
              <p className="text-sm text-muted-foreground">{t("tabSoon")}</p>
              <DiscussButton topic={t(`tabs.${id}`)} />
            </Card>
          </TabsContent>
        ))}
    </Tabs>
  );
}
