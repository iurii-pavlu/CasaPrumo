"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { CalendarDays, Clock, Settings2, Wallet } from "lucide-react";
import { PathIcon } from "@/components/common/path-icon";
import { useClock } from "@/components/common/use-clock";
import { sections } from "@/config/sections";
import { company } from "@/demo/company";
import { formatDayParts } from "@/lib/dates";
import { formatMoneyChange, formatMoneyWhole } from "@/lib/format";
import { canAccess, canSeeCash } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { useDemoRole } from "./demo-role";
import { useActiveSection } from "./use-active-section";

export function OwnerHeader() {
  const t = useTranslations();
  const locale = useLocale();
  const active = useActiveSection();
  const [role] = useDemoRole();
  const clock = useClock();
  const { weekday, date } = formatDayParts(company.today, locale);
  const change = company.cashChangeTodayCents;

  return (
    <header className="flex flex-wrap items-center gap-x-5 gap-y-2 bg-shell px-4 py-2.5 text-white md:px-5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 md:flex-none">
        <span className="text-[11px] tracking-[0.06em] text-[#AAB6C0] uppercase">{t("common.brand")}</span>
        <span className="truncate text-lg font-bold" data-testid="section-title">
          {t(`sectionTitles.${active}`)}
        </span>
      </div>

      {/* On phones the bottom bar replaces the dock (MobileTabBar). */}
      <nav
        aria-label={t("shell.sectionsNav")}
        className="hidden flex-1 justify-center gap-1 overflow-x-auto md:flex"
      >
        {sections
          .filter((s) => canAccess(role, s.id))
          .map((s) => {
            const isActive = s.id === active;
            return (
              <Link
                key={s.id}
                href={`/${s.id}`}
                aria-current={isActive ? "page" : undefined}
                className="flex min-w-[60px] flex-col items-center gap-1 rounded-md p-0.5 focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none"
              >
                <span className="text-[10.5px] whitespace-nowrap text-shell-muted">
                  {t(`sections.${s.id}`)}
                </span>
                <span
                  className="flex size-[34px] items-center justify-center rounded-[9px]"
                  style={{ backgroundColor: s.color }}
                >
                  <PathIcon d={s.icon} />
                </span>
                <span className={cn("size-[5px] rounded-full", isActive ? "bg-white" : "bg-transparent")} />
              </Link>
            );
          })}
      </nav>

      <div className="flex items-center gap-4 text-[13px] md:basis-full">
        {canSeeCash(role) && (
          <span className="flex items-center gap-1.5" aria-label={t("shell.cash")}>
            <Wallet className="size-4 text-shell-muted" aria-hidden="true" />
            <b className="font-semibold">{formatMoneyWhole(company.cashCents)}</b>
            <span className={change >= 0 ? "text-positive-on-dark" : "text-[#FF9C9C]"}>
              {formatMoneyChange(change)}
            </span>
          </span>
        )}
        <span className="hidden items-center gap-1.5 md:flex">
          <CalendarDays className="size-4 text-shell-muted" aria-hidden="true" />
          {t("shell.sprintDay", { weekday, date, day: company.sprint.day, length: company.sprint.length })}
        </span>
        <span className="hidden items-center gap-1.5 tabular-nums md:flex">
          <Clock className="size-4 text-shell-muted" aria-hidden="true" />
          {clock ?? "--:--"}
        </span>
        {canAccess(role, "settings") && (
          <Link
            href="/settings"
            aria-label={t("shell.settings")}
            title={t("shell.settings")}
            aria-current={active === "settings" ? "page" : undefined}
            className="flex size-8 items-center justify-center rounded-lg border border-shell-border md:ml-auto"
          >
            <Settings2 className="size-4 text-shell-muted" aria-hidden="true" />
          </Link>
        )}
      </div>
    </header>
  );
}
