"use client";

import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useDemoRole } from "@/components/shell/demo-role";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { company } from "@/demo/company";
import { socialAccounts, socialCalendarStart, socialMedia, type SocialPost } from "@/demo/social";
import { canAccess } from "@/lib/permissions";
import { AccountsCard } from "./accounts-card";
import { CalendarTab } from "./calendar-tab";
import { ComposerTab } from "./composer-tab";
import { canComposePosts, createPosts, localMinute, type ComposerForm } from "./logic";
import { PostDrawer } from "./post-drawer";
import { StatsTab } from "./stats-tab";
import { useSocialPosts } from "./use-social-posts";

const tabIds = ["calendar", "compose", "stats"] as const;
type TabId = (typeof tabIds)[number];

/** The day after the demo anchor: the composer's default publish date. */
function nextDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/**
 * Social (S-18, docs/03_screens.md): Календарь · Новый пост · Статистика and
 * the connected accounts. One company profile per network serves both cities,
 * so the city tabs do not filter here. Nothing is published in Phase A.
 */
export function SocialScreen() {
  const t = useTranslations("social");
  const [role] = useDemoRole();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { posts, add } = useSocialPosts();
  const [month, setMonth] = useState(socialCalendarStart);
  const [open, setOpen] = useState<SocialPost | null>(null);

  const tabParam = params.get("tab");
  const tab: TabId = (tabIds as readonly string[]).includes(tabParam ?? "")
    ? (tabParam as TabId)
    : "calendar";
  const setTab = (next: string) => {
    const sp = new URLSearchParams(params);
    if (next === "calendar") sp.delete("tab");
    else sp.set("tab", next);
    const qs = sp.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const canCompose = canComposePosts(role);
  const now = localMinute(company.now);

  const save = (form: ComposerForm, mode: "draft" | "schedule") => {
    const created = createPosts(role, form, mode, {
      media: socialMedia,
      accounts: socialAccounts,
      now,
      existingIds: posts.map((p) => p.id),
    });
    add(created);
    toast(t(mode === "schedule" ? "compose.scheduled" : "compose.drafted", { count: created.length }));
    setMonth(form.date.slice(0, 7));
    setTab("calendar");
  };

  return (
    <ScreenState
      skeleton={
        <div className="grid gap-3 lg:grid-cols-[1fr_320px]">
          <SkeletonBlock className="h-[480px]" />
          <SkeletonBlock className="h-72" />
        </div>
      }
      empty={{ text: t("empty") }}
      errorText={t("error")}
    >
      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="overflow-x-auto">
              <TabsList>
                {tabIds.map((id) => (
                  <TabsTrigger key={id} value={id}>
                    {t(`tabs.${id}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            <DiscussButton topic={t("discuss")} />
          </div>
          <p className="text-xs text-muted-foreground" data-testid="social-shared-note">
            {t("sharedNote")}
          </p>
          <TabsContent value="calendar">
            <CalendarTab
              posts={posts}
              month={month}
              onMonthChange={setMonth}
              today={company.today}
              onOpen={setOpen}
            />
          </TabsContent>
          <TabsContent value="compose">
            <ComposerTab
              accounts={socialAccounts}
              now={now}
              defaultDate={nextDay(company.today)}
              canCompose={canCompose}
              onSave={save}
            />
          </TabsContent>
          <TabsContent value="stats">
            <StatsTab posts={posts} onOpen={setOpen} />
          </TabsContent>
        </Tabs>

        <AccountsCard accounts={socialAccounts} canOpenSettings={canAccess(role, "settings")} />
      </div>
      <PostDrawer post={open} onClose={() => setOpen(null)} />
    </ScreenState>
  );
}
