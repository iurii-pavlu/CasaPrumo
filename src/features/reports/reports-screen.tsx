"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useDemoRole } from "@/components/shell/demo-role";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { canBuildReports, canSeeAiUsage, canSeeJournal } from "@/lib/permissions";
import { AiUsageTab } from "./ai-usage-tab";
import { BuilderTab } from "./builder-tab";
import type { ReportsData } from "./data";
import type { JournalData } from "./journal-data";
import { backupRunsFor, journalFor } from "./journal-access";
import { JournalTab } from "./journal-tab";
import { aiUsageFor } from "./report-access";
import { ReportsDataProvider } from "./reports-context";

const tabIds = ["journal", "builder", "ai-usage"] as const;
type TabId = (typeof tabIds)[number];
const tabKey = { journal: "journal", builder: "builder", "ai-usage": "aiUsage" } as const;

/**
 * Reports (S-21–S-23, docs/03_screens.md): Журнал и копии · Отчёты · Расход ИИ.
 * The journal, backups and AI usage are owner-only; the accountant gets the
 * report builder and its exports only (docs/03_screens.md §8).
 */
export function ReportsScreen({
  builder,
  journal,
}: {
  /** The asked report; null while another tab is open (C-18). */
  builder: ReportsData | null;
  journal: JournalData | null;
}) {
  const t = useTranslations("reports");
  const [role] = useDemoRole();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const allowed = tabIds.filter(
    (id) =>
      (id === "journal" && canSeeJournal(role)) ||
      (id === "builder" && canBuildReports(role)) ||
      (id === "ai-usage" && canSeeAiUsage(role)),
  );
  const tabParam = params.get("tab");
  const tab: TabId = (allowed as readonly string[]).includes(tabParam ?? "")
    ? (tabParam as TabId)
    : allowed[0];
  const setTab = (next: string) => {
    const sp = new URLSearchParams(params);
    if (next === allowed[0]) sp.delete("tab");
    else sp.set("tab", next);
    const qs = sp.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  return (
    <ScreenState
      skeleton={
        <div className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <SkeletonBlock key={i} className="h-24" />
            ))}
          </div>
          <SkeletonBlock className="h-96" />
        </div>
      }
      empty={{ text: t("empty") }}
      errorText={t("error")}
    >
      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <div className="overflow-x-auto">
          <TabsList>
            {allowed.map((id) => (
              <TabsTrigger key={id} value={id}>
                {t(`tabs.${tabKey[id]}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {allowed.includes("journal") && journal && (
          <TabsContent value="journal">
            <JournalTab
              data={
                journal.source === "demo"
                  ? { ...journal, events: journalFor(role), runs: backupRunsFor(role) }
                  : journal
              }
            />
          </TabsContent>
        )}
        {allowed.includes("builder") && builder && (
          <TabsContent value="builder">
            <ReportsDataProvider data={builder}>
              <BuilderTab role={role} />
            </ReportsDataProvider>
          </TabsContent>
        )}
        {allowed.includes("ai-usage") && (
          <TabsContent value="ai-usage">
            <AiUsageTab rows={aiUsageFor(role)} />
          </TabsContent>
        )}
      </Tabs>
    </ScreenState>
  );
}
