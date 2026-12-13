"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useDemoRole } from "@/components/shell/demo-role";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Card, CardLabel } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { canSeeJournal } from "@/lib/permissions";
import { backupRunsFor, journalFor } from "./journal-access";
import { JournalTab } from "./journal-tab";

const tabIds = ["journal", "builder", "ai-usage"] as const;
type TabId = (typeof tabIds)[number];
const tabKey = { journal: "journal", builder: "builder", "ai-usage": "aiUsage" } as const;

/** Stand-in for the report builder and AI usage until A-25b builds them. */
function SoonCard({ tab }: { tab: "builder" | "aiUsage" }) {
  const t = useTranslations("reports");
  return (
    <Card className="p-4" data-testid={`reports-soon-${tab}`}>
      <CardLabel>{t(`tabs.${tab}`)}</CardLabel>
      <p className="text-sm text-muted-foreground">{t(`soon.${tab}`)}</p>
      <DiscussButton topic={t(`tabs.${tab}`)} className="self-start" />
    </Card>
  );
}

/**
 * Reports (S-21–S-23, docs/03_screens.md): Журнал и копии · Отчёты · Расход ИИ.
 * The journal and backups are owner-only; the accountant gets the report
 * exports only (docs/03_screens.md §8).
 */
export function ReportsScreen() {
  const t = useTranslations("reports");
  const [role] = useDemoRole();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const allowed: readonly TabId[] = canSeeJournal(role) ? tabIds : ["builder"];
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
        {allowed.includes("journal") && (
          <TabsContent value="journal">
            <JournalTab events={journalFor(role)} runs={backupRunsFor(role)} />
          </TabsContent>
        )}
        <TabsContent value="builder">
          <SoonCard tab="builder" />
        </TabsContent>
        {allowed.includes("ai-usage") && (
          <TabsContent value="ai-usage">
            <SoonCard tab="aiUsage" />
          </TabsContent>
        )}
      </Tabs>
    </ScreenState>
  );
}
