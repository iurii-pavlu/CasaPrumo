"use client";

import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useDemoRole, useDemoViewer } from "@/components/shell/demo-role";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { company } from "@/demo/company";
import type { SocialPost } from "@/demo/social";
import { socialFor } from "./access";
import { canAccess } from "@/lib/permissions";
import { AccountsCard } from "./accounts-card";
import type { SocialData } from "./data";
import { CalendarTab } from "./calendar-tab";
import { ComposerTab } from "./composer-tab";
import { createPosts, localMinute, type ComposerForm } from "./logic";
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
 * Reads through `socialFor`: a content contractor gets the calendar and the
 * stats of own posts only (A-34b), without the composer and the accounts.
 */
export function SocialScreen({ data }: { data: SocialData }) {
  const t = useTranslations("social");
  const [role] = useDemoRole();
  const viewer = useDemoViewer();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { posts, add } = useSocialPosts(data.posts);
  const [month, setMonth] = useState(data.calendarStart);
  const [open, setOpen] = useState<SocialPost | null>(null);

  const view = socialFor(viewer, posts, { media: data.media, accounts: data.accounts });
  const ownOnly = view?.scope === "ownPosts";
  const tabs: readonly TabId[] = ownOnly ? ["calendar", "stats"] : tabIds;
  const tabParam = params.get("tab");
  const tab: TabId = (tabs as readonly string[]).includes(tabParam ?? "") ? (tabParam as TabId) : "calendar";
  const setTab = (next: string) => {
    const sp = new URLSearchParams(params);
    if (next === "calendar") sp.delete("tab");
    else sp.set("tab", next);
    const qs = sp.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const now = localMinute(company.now);

  const save = (form: ComposerForm, mode: "draft" | "schedule") => {
    const created = createPosts(role, form, mode, {
      media: data.media,
      accounts: data.accounts,
      now,
      existingIds: posts.map((p) => p.id),
    });
    add(created);
    toast(t(mode === "schedule" ? "compose.scheduled" : "compose.drafted", { count: created.length }));
    setMonth(form.date.slice(0, 7));
    setTab("calendar");
  };

  if (!view) {
    return (
      <Card className="p-4" data-testid="social-none">
        <p className="text-sm text-muted-foreground">{t("emptyOwn")}</p>
      </Card>
    );
  }

  return (
    <ScreenState
      skeleton={
        <div className="grid gap-3 lg:grid-cols-[1fr_320px]">
          <SkeletonBlock className="h-[480px]" />
          <SkeletonBlock className="h-72" />
        </div>
      }
      empty={{ text: t(ownOnly ? "emptyOwn" : "empty") }}
      errorText={t("error")}
    >
      <div
        className={
          view.accounts
            ? "grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_320px]"
            : "grid grid-cols-[minmax(0,1fr)] items-start gap-3"
        }
      >
        <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="overflow-x-auto">
              <TabsList>
                {tabs.map((id) => (
                  <TabsTrigger key={id} value={id}>
                    {t(`tabs.${id}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            <DiscussButton topic={t("discuss")} />
          </div>
          <p className="text-xs text-muted-foreground" data-testid="social-shared-note">
            {t(ownOnly ? "sharedNoteOwn" : "sharedNote")}
          </p>
          <TabsContent value="calendar">
            <CalendarTab
              posts={view.posts}
              month={month}
              onMonthChange={setMonth}
              today={company.today}
              onOpen={setOpen}
            />
          </TabsContent>
          {!ownOnly && (
            <TabsContent value="compose">
              <ComposerTab
                accounts={data.accounts}
                media={data.media}
                now={now}
                defaultDate={nextDay(company.today)}
                canCompose={view.canCompose}
                onSave={save}
              />
            </TabsContent>
          )}
          <TabsContent value="stats">
            <StatsTab
              posts={view.posts}
              ownOnly={ownOnly}
              onOpen={setOpen}
              followerWeeks={data.followerWeeks}
              period={data.period}
            />
          </TabsContent>
        </Tabs>

        {view.accounts && (
          <AccountsCard
            accounts={view.accounts}
            followerWeeks={data.followerWeeks}
            canOpenSettings={canAccess(role, "settings")}
          />
        )}
      </div>
      <PostDrawer post={open} media={view.media} onClose={() => setOpen(null)} />
    </ScreenState>
  );
}
