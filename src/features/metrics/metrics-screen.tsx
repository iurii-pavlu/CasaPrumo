"use client";

import { useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { Drawer } from "@/components/blocks/drawer";
import { useDemoRole } from "@/components/shell/demo-role";
import { Button } from "@/components/ui/button";
import type { Experiment } from "@/demo/metrics";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { AlertsTab } from "./alerts-tab";
import { HowCountedProvider } from "./how-counted";
import type { MetricsData } from "./data";
import { asSeenBy } from "./logic";
import { MetricsDataProvider, useMetricsData } from "./metrics-context";
import { AlertsCard, ChannelsCard, FunnelCard, LeadingCard } from "./main-blocks";
import { AiVisibilityCard, ExperimentCard, SourcesStrip, UnitEconomicsCard } from "./more-blocks";
import { OmtmCard } from "./omtm-card";

const tabIds = ["funnel", "channels", "unit", "alerts", "experiments"] as const;
type TabId = (typeof tabIds)[number];
const periods = ["today", "days7", "sprint", "days30", "custom"] as const;

/** Metrics (S-17, docs/mockups/Metrics.dc.html): main tab and four more tabs. */
export function MetricsScreen({ data }: { data: MetricsData }) {
  const [role] = useDemoRole();
  const seen = useMemo(() => asSeenBy(role, data), [role, data]);
  return (
    <MetricsDataProvider data={seen}>
      <HowCountedProvider>
        <MetricsTabs />
      </HowCountedProvider>
    </MetricsDataProvider>
  );
}

function MetricsTabs() {
  const { experimentOfWeek, pastExperiments } = useMetricsData();
  const t = useTranslations("metrics");
  const tExp = useTranslations("metrics.experiment");
  const locale = useLocale();
  const [experiment, setExperiment] = useState<Experiment>(experimentOfWeek);
  const [editingExperiment, setEditingExperiment] = useState(false);
  const [hypothesisDraft, setHypothesisDraft] = useState("");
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

  const launch = () => {
    setExperiment((e) => ({ ...e, status: "running" }));
    toast(tExp("launched"));
  };
  const edit = () => {
    setHypothesisDraft(experiment.hypothesis[locale]);
    setEditingExperiment(true);
  };
  const experimentCard = <ExperimentCard experiment={experiment} onLaunch={launch} onEdit={edit} />;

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
            <div className="lg:col-span-2">
              <AiVisibilityCard />
            </div>
            {experimentCard}
            <UnitEconomicsCard />
            <div className="lg:col-span-2">
              <SourcesStrip />
            </div>
          </div>
        </ScreenState>
      </TabsContent>

      <TabsContent value="channels" className="flex flex-col gap-4" data-testid="metrics-tab-channels">
        <ChannelsCard />
        <AiVisibilityCard />
        <SourcesStrip />
      </TabsContent>

      <TabsContent value="unit" data-testid="metrics-tab-unit">
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[480px_minmax(0,1fr)]">
          <UnitEconomicsCard detailed />
          <ChannelsCard />
        </div>
      </TabsContent>

      <TabsContent value="alerts" data-testid="metrics-tab-alerts">
        <AlertsTab onCreateExperiment={() => setTab("experiments")} />
      </TabsContent>

      <TabsContent value="experiments" className="flex flex-col gap-4" data-testid="metrics-tab-experiments">
        {experimentCard}
        <h2 className="text-base font-bold">{tExp("past")}</h2>
        {pastExperiments.map((e) => (
          <ExperimentCard key={e.id} experiment={e} />
        ))}
      </TabsContent>

      <Drawer open={editingExperiment} onOpenChange={setEditingExperiment} title={tExp("editTitle")}>
        <form
          className="flex flex-col gap-3 px-4 pb-4"
          onSubmit={(e) => {
            e.preventDefault();
            setExperiment((x) => ({ ...x, hypothesis: { ...x.hypothesis, [locale]: hypothesisDraft } }));
            setEditingExperiment(false);
          }}
        >
          <label className="flex flex-col gap-1 text-sm">
            {tExp("hypothesis")}
            <textarea
              value={hypothesisDraft}
              onChange={(e) => setHypothesisDraft(e.target.value)}
              rows={4}
              className="rounded-lg border border-border-strong px-3 py-2 text-base"
            />
          </label>
          <Button type="submit" size="touch">
            {tExp("save")}
          </Button>
        </form>
      </Drawer>
    </Tabs>
  );
}
