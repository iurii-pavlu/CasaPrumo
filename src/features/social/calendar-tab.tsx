"use client";

import { useLocale, useTranslations } from "next-intl";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { SocialPost } from "@/demo/social";
import type { Locale } from "@/i18n/config";
import { formatDayParts } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { monthGrid, postsByDay, postsInMonth, postDate, shiftMonth } from "./logic";
import { NetworkName, PostChip, PostStatusChip } from "./parts";

/** "декабрь 2026" / "dezembro de 2026". */
export function monthTitle(month: string, locale: Locale): string {
  const [y, m] = month.split("-").map(Number);
  const text = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(y, m - 1, 15)))
    .replace(/\s*г\.$/, "");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

interface Props {
  posts: readonly SocialPost[];
  month: string;
  onMonthChange: (month: string) => void;
  today: string;
  onOpen: (post: SocialPost) => void;
}

/** Календарь (S-18): month grid on desktop, the month's days with posts as a list on phones. */
export function CalendarTab({ posts, month, onMonthChange, today, onOpen }: Props) {
  const t = useTranslations("social.calendar");
  const locale = useLocale() as Locale;
  const weeks = monthGrid(month);
  const byDay = postsByDay(posts);
  const monthPosts = postsInMonth(posts, month);
  const days = [...new Set(monthPosts.map(postDate))];

  return (
    <Card className="gap-3 p-3 md:p-4" data-testid="social-calendar">
      <div className="flex items-center justify-between gap-2">
        <Button
          variant="outline"
          size="icon"
          onClick={() => onMonthChange(shiftMonth(month, -1))}
          aria-label={t("prev")}
        >
          <ChevronLeft aria-hidden="true" />
        </Button>
        <h2 className="text-base font-bold" data-testid="calendar-month">
          {monthTitle(month, locale)}
        </h2>
        <Button
          variant="outline"
          size="icon"
          onClick={() => onMonthChange(shiftMonth(month, 1))}
          aria-label={t("next")}
        >
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>

      <div className="hidden md:block" data-testid="calendar-grid">
        <div className="grid grid-cols-7 gap-1 pb-1 text-center text-[11px] font-semibold text-muted-foreground uppercase">
          {weeks[0].map((d) => (
            <span key={d.date}>{formatDayParts(d.date, locale).weekday}</span>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {weeks.flat().map((day) => {
            const list = byDay.get(day.date) ?? [];
            const isToday = day.date === today;
            return (
              <div
                key={day.date}
                data-testid={`day-${day.date}`}
                className={cn(
                  "flex min-h-24 min-w-0 flex-col gap-1 rounded-md border border-border p-1",
                  !day.inMonth && "bg-muted/60 opacity-60",
                  isToday && "border-primary ring-1 ring-primary",
                )}
              >
                <span
                  className={cn(
                    "text-[11px] tabular-nums",
                    isToday ? "font-bold text-primary" : "text-muted-foreground",
                  )}
                >
                  {Number(day.date.slice(8))}
                  {isToday && ` · ${t("today")}`}
                </span>
                {list.map((post) => (
                  <PostChip key={post.id} post={post} onOpen={onOpen} />
                ))}
              </div>
            );
          })}
        </div>
      </div>

      <ul className="flex flex-col gap-3 md:hidden" data-testid="calendar-list">
        {days.map((date) => {
          const { weekday, date: dd } = formatDayParts(date, locale);
          return (
            <li key={date} className="flex flex-col gap-1.5">
              <span
                className={cn(
                  "text-xs font-semibold",
                  date === today ? "text-primary" : "text-muted-foreground",
                )}
              >
                {weekday}, {dd}
                {date === today && ` · ${t("today")}`}
              </span>
              {(byDay.get(date) ?? []).map((post) => (
                <button
                  key={post.id}
                  type="button"
                  onClick={() => onOpen(post)}
                  data-testid="post-row"
                  data-status={post.status}
                  className={cn(
                    "flex min-h-11 items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2 text-left text-[13px]",
                    post.status === "draft" ? "border-dashed border-ink-soft/60" : "border-border",
                  )}
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="flex items-center gap-2 text-xs text-muted-foreground">
                      <NetworkName network={post.network} />
                      <span className="tabular-nums">{post.at.slice(11, 16)}</span>
                    </span>
                    <span className="truncate font-medium">{post.title[locale]}</span>
                  </span>
                  <PostStatusChip status={post.status} />
                </button>
              ))}
            </li>
          );
        })}
        {days.length === 0 && <li className="text-sm text-muted-foreground">{t("noPosts")}</li>}
      </ul>

      <p className="text-xs text-muted-foreground">{t("legend")}</p>
    </Card>
  );
}
