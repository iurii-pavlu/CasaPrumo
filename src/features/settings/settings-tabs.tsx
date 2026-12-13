"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { settingsTabs } from "./tabs";

/** Tab strip under the top bar with the «only the owner can change» note (mockup Settings). */
export function SettingsTabs() {
  const t = useTranslations("settings");
  const active = usePathname().split("/")[2] ?? "";
  return (
    <div
      className="-mx-4 -mt-5 mb-4 flex flex-wrap items-center gap-x-6 border-b border-border bg-white/60 px-4 md:-mx-6 md:px-6"
      data-testid="settings-tabs"
    >
      <nav aria-label={t("tabsLabel")} className="-mb-px flex max-w-full gap-x-5 overflow-x-auto">
        {settingsTabs.map((tab) => {
          const current = tab === active;
          return (
            <Link
              key={tab}
              href={`/settings/${tab}`}
              aria-current={current ? "page" : undefined}
              className={cn(
                "flex min-h-11 items-center border-b-2 text-sm whitespace-nowrap",
                current
                  ? "border-ink font-semibold text-ink"
                  : "border-transparent text-ink-soft hover:text-ink",
              )}
            >
              {t(`tabs.${tab}`)}
            </Link>
          );
        })}
      </nav>
      <span className="py-2 text-[13px] text-ink-soft md:ml-auto">{t("ownerOnly")}</span>
    </div>
  );
}
