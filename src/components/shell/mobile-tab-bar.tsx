"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { MoreHorizontal, Settings2, ShieldCheck } from "lucide-react";
import { LocaleSwitch } from "@/components/common/locale-switch";
import { PathIcon } from "@/components/common/path-icon";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { mobileBarSections } from "@/config/sections";
import { canAccess } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { useDemoRole, useDemoViewer } from "./demo-role";
import { navItems } from "./nav-items";
import { SignOutButton } from "@/features/auth/sign-out-button";
import { RoleSwitcher } from "./role-switcher";
import { useActiveSection } from "./use-active-section";

/**
 * Phone navigation (docs/03_screens.md §4.2): Home and up to four sections in a
 * bottom bar, everything else in the "Ещё" sheet with language and the role switcher.
 * Both lists follow the role matrix.
 */
export function MobileTabBar() {
  const t = useTranslations();
  const active = useActiveSection();
  const [role] = useDemoRole();
  const { work, pages } = useDemoViewer();
  const [moreOpen, setMoreOpen] = useState(false);
  const allowed = navItems(role, work, pages);
  // A contractor has at most three pages (panel, Social, Goals): all in the bar.
  const isBarItem = (id: string) =>
    role === "contractor" || id === "home" || (mobileBarSections as readonly string[]).includes(id);
  const inBar = allowed.filter((s) => isBarItem(s.id));
  const inMore = allowed.filter((s) => !isBarItem(s.id));
  const moreActive = !inBar.some((s) => s.id === active);

  return (
    <>
      <nav
        aria-label={t("shell.mobileNav")}
        className="fixed inset-x-0 bottom-0 z-30 flex border-t border-border bg-card px-1 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:hidden"
      >
        {inBar.map((s) => {
          const isActive = s.id === active;
          return (
            <Link
              key={s.id}
              href={`/${s.id}`}
              aria-current={isActive ? "page" : undefined}
              className={cn(
                "flex min-h-12 min-w-0 flex-1 flex-col items-center justify-center gap-1 text-[11px]",
                isActive ? "font-semibold text-ink" : "text-muted-foreground",
              )}
            >
              <span
                className="flex size-7 items-center justify-center rounded-lg"
                style={{ backgroundColor: s.color }}
              >
                <PathIcon d={s.icon} size={16} />
              </span>
              {t(`sections.${s.id}`)}
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          aria-expanded={moreOpen}
          className={cn(
            "flex min-h-12 min-w-0 flex-1 flex-col items-center justify-center gap-1 text-[11px]",
            moreActive ? "font-semibold text-ink" : "text-muted-foreground",
          )}
        >
          <span className="flex size-7 items-center justify-center rounded-lg bg-[#5F6B76]">
            <MoreHorizontal className="size-4 text-white" aria-hidden="true" />
          </span>
          {t("shell.more")}
        </button>
      </nav>

      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent
          side="bottom"
          className="max-h-[85dvh] overflow-y-auto rounded-t-2xl pb-[max(1rem,env(safe-area-inset-bottom))] md:hidden"
        >
          <SheetHeader>
            <SheetTitle>{t("shell.more")}</SheetTitle>
          </SheetHeader>
          <div className="flex flex-col gap-4 px-4">
            {inMore.length > 0 && (
              <div className="grid grid-cols-4 gap-2">
                {inMore.map((s) => (
                  <Link
                    key={s.id}
                    href={`/${s.id}`}
                    onClick={() => setMoreOpen(false)}
                    aria-current={s.id === active ? "page" : undefined}
                    className="flex min-h-16 flex-col items-center gap-1 rounded-lg p-1 text-center text-[11px]"
                  >
                    <span
                      className="flex size-10 items-center justify-center rounded-[10px]"
                      style={{ backgroundColor: s.color }}
                    >
                      <PathIcon d={s.icon} size={20} />
                    </span>
                    {t(`sections.${s.id}`)}
                  </Link>
                ))}
              </div>
            )}
            {canAccess(role, "settings") && (
              <Link
                href="/settings"
                onClick={() => setMoreOpen(false)}
                className="flex min-h-11 items-center gap-2 rounded-md px-3 text-sm hover:bg-surface"
              >
                <Settings2 className="size-4" aria-hidden="true" />
                {t("shell.settings")}
              </Link>
            )}
            <Link
              href="/account"
              onClick={() => setMoreOpen(false)}
              className="flex min-h-11 items-center gap-2 rounded-md px-3 text-sm hover:bg-surface"
              data-testid="account-link-mobile"
            >
              <ShieldCheck className="size-4" aria-hidden="true" />
              {t("account.link")}
            </Link>
            <div className="flex items-center justify-between px-3">
              <span className="text-sm">{t("common.language")}</span>
              <LocaleSwitch />
            </div>
            <RoleSwitcher onSwitched={() => setMoreOpen(false)} />
            <SignOutButton
              withIcon
              className="flex min-h-11 items-center gap-2 rounded-md px-3 text-sm hover:bg-surface"
            />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
