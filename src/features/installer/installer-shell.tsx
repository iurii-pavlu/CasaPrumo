"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { CalendarDays, Home, MessageSquare, Package, User, Wrench } from "lucide-react";
import { MapBackground } from "@/components/common/map-background";
import { useSwitchLocale } from "@/components/common/locale-switch";
import type { InstallerData } from "./data";
import { InstallerChat } from "./installer-chat";
import { MeasurementsProvider } from "./measurements-context";
import { PixTestModeBadge } from "./pix-charge";
import { WorkdayProvider } from "./workday-context";
import { formatDayParts } from "@/lib/dates";
import { cn } from "@/lib/utils";

const tabs = [
  { href: "/m", key: "today", Icon: Home },
  { href: "/m/agenda", key: "agenda", Icon: CalendarDays },
  { href: "/m/estoque", key: "stock", Icon: Package },
  { href: "/m/perfil", key: "profile", Icon: User },
] as const;

/**
 * Installer phone app (docs/mockups/Workshop.dc.html): full-screen on a phone,
 * a 390 px phone column over the map on a desktop. Big tap targets (≥ 48 px).
 */
export function InstallerShell({ data, children }: { data: InstallerData; children: React.ReactNode }) {
  const t = useTranslations("installer");
  const tCities = useTranslations("cities");
  const tChat = useTranslations("installerChat");
  const locale = useLocale();
  const pathname = usePathname();
  const { switchTo, pending } = useSwitchLocale();
  // S-27 deep link: /m?chat=1 opens the assistant.
  const searchParams = useSearchParams();
  // The assistant answers from the demo set only until the real one (phase E): hidden with the database.
  const withChat = data.source === "demo";
  const [chatOpen, setChatOpen] = useState(() => withChat && searchParams.get("chat") === "1");
  const closeChat = useCallback(() => setChatOpen(false), []);
  const { weekday, date } = formatDayParts(data.today, locale);
  const cityId = data.jobs[0]?.cityId;

  return (
    <WorkdayProvider data={data}>
      <div className="relative min-h-dvh bg-page md:flex md:items-center md:justify-center md:bg-[#8FB0C2] md:py-6">
        <div className="hidden md:block">
          <MapBackground />
        </div>
        <div className="relative mx-auto flex h-dvh w-full flex-col overflow-hidden bg-page text-ink md:h-[min(844px,calc(100dvh-3rem))] md:w-[390px] md:rounded-[28px] md:shadow-[0_24px_64px_rgba(16,28,40,0.35)]">
          <header className="flex shrink-0 items-center justify-between bg-shell px-4 py-3.5 pt-[max(0.875rem,env(safe-area-inset-top))] text-white">
            <div className="flex items-center gap-2.5">
              <span className="flex size-[34px] items-center justify-center rounded-[9px] bg-[#5F6B76]">
                <Wrench className="size-[18px]" aria-hidden="true" />
              </span>
              <div className="flex flex-col">
                <span className="flex items-center gap-2 text-[17px] font-bold">
                  {t("appTitle")}
                  {data.source === "db" && data.pixTestMode && <PixTestModeBadge />}
                </span>
                <span className="text-xs text-shell-muted">
                  {cityId
                    ? t("headerSubtitle", { weekday, date, city: tCities(cityId) })
                    : t("headerSubtitleNoCity", { weekday, date })}
                </span>
              </div>
            </div>
            <button
              type="button"
              disabled={pending}
              onClick={() => switchTo(locale === "ru" ? "pt-BR" : "ru")}
              aria-label={t("languageToggle")}
              data-testid="installer-locale-toggle"
              className="min-h-10 rounded-lg border border-[#5B6874] px-2.5 text-xs font-semibold"
            >
              <span className={locale === "pt-BR" ? "text-white" : "text-shell-muted"}>PT</span>
              {" · "}
              <span className={locale === "ru" ? "text-white" : "text-shell-muted"}>RU</span>
            </button>
          </header>

          <main className="flex flex-1 flex-col gap-3 overflow-y-auto px-3.5 pt-3.5 pb-24">
            <MeasurementsProvider data={data}>{children}</MeasurementsProvider>
          </main>

          <nav
            aria-label={t("nav.label")}
            className="flex shrink-0 justify-around border-t border-border bg-card px-2 pt-2 pb-[max(0.875rem,env(safe-area-inset-bottom))] text-[11px]"
          >
            {tabs.map(({ href, key, Icon }) => {
              const active = pathname === href;
              return (
                <Link
                  key={key}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex min-h-12 min-w-16 flex-col items-center justify-center gap-1",
                    active ? "font-semibold text-ink" : "text-muted-foreground",
                  )}
                >
                  <Icon className="size-[22px]" aria-hidden="true" />
                  {t(`nav.${key}`)}
                </Link>
              );
            })}
          </nav>

          {withChat && (
            <button
              type="button"
              onClick={() => setChatOpen(true)}
              aria-label={tChat("open")}
              data-testid="installer-chat-open"
              className="absolute right-4 bottom-[88px] flex size-14 items-center justify-center rounded-full bg-primary text-white shadow-[0_8px_20px_rgba(16,28,40,0.3)]"
            >
              <MessageSquare className="size-6" aria-hidden="true" />
            </button>
          )}
          {chatOpen && <InstallerChat onClose={closeChat} />}
        </div>
      </div>
    </WorkdayProvider>
  );
}
