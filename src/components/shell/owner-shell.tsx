"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { MessageSquare } from "lucide-react";
import { MapBackground } from "@/components/common/map-background";
import { cn } from "@/lib/utils";
import { CityTabs } from "./city-tabs";
import { HelpDialog } from "./help-dialog";
import { OwnerChat } from "./owner-chat";
import { OwnerFooter } from "./owner-footer";
import { OwnerHeader } from "./owner-header";
import { usePlainView } from "./plain-view";
import { useActiveSection } from "./use-active-section";

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
  );
}

/**
 * Owner dashboard shell (docs/PLANNER_DEV.md 3.3, docs/03_screens.md §4.1):
 * blurred map, app window with dark top bar and section dock, city tabs,
 * footer shortcuts and the "Discuss the numbers" chat.
 * Keyboard: F1 help, F2 chat, V plain view, Esc close then back to Goals.
 */
export function OwnerShell({ children }: { children: React.ReactNode }) {
  const t = useTranslations("shell");
  const router = useRouter();
  const active = useActiveSection();
  const [chatOpen, setChatOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [plainView, togglePlainView] = usePlainView();

  const close = useCallback(() => {
    if (chatOpen) setChatOpen(false);
    else if (active !== "goals") router.push("/goals");
  }, [chatOpen, active, router]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Radix dialogs handle their own Esc; leave them alone.
      if (document.querySelector('[role="dialog"][data-state="open"]')) return;
      if (e.key === "F1") {
        e.preventDefault();
        setHelpOpen(true);
      } else if (e.key === "F2") {
        e.preventDefault();
        setChatOpen((o) => !o);
      } else if (e.key === "Escape") {
        close();
      } else if (
        (e.key === "v" || e.key === "V") &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !isTyping(e.target)
      ) {
        togglePlainView();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, togglePlainView]);

  return (
    <div
      className={cn("relative min-h-dvh overflow-hidden text-ink", plainView ? "bg-page" : "bg-[#8FB0C2]")}
      data-plain-view={plainView || undefined}
    >
      {!plainView && (
        <div className="hidden md:block" data-testid="map-background">
          <MapBackground />
        </div>
      )}
      <div className="relative flex justify-center md:px-4 md:py-6">
        <div
          className={cn(
            "flex min-h-dvh w-full max-w-[1360px] flex-col overflow-hidden bg-page md:min-h-[calc(100dvh-3rem)] md:rounded-2xl md:border",
            plainView
              ? "md:border-border"
              : "md:border-white/60 md:bg-window md:shadow-[0_24px_64px_rgba(16,28,40,0.28)] md:backdrop-blur-md",
          )}
        >
          <OwnerHeader />
          <CityTabs />
          <main className="flex-1 px-4 pt-5 pb-24 md:px-6 md:pb-6">{children}</main>
          <OwnerFooter
            plainView={plainView}
            onHelp={() => setHelpOpen(true)}
            onToggleChat={() => setChatOpen((o) => !o)}
            onTogglePlainView={togglePlainView}
            onClose={close}
          />
        </div>
      </div>

      <button
        type="button"
        onClick={() => setChatOpen((o) => !o)}
        aria-expanded={chatOpen}
        className="fixed right-4 bottom-4 z-30 flex min-h-12 items-center gap-2 rounded-full bg-primary px-4 text-sm font-semibold text-white shadow-[0_8px_20px_rgba(16,28,40,0.3)] md:right-8 md:bottom-20"
      >
        <MessageSquare className="size-4" aria-hidden="true" />
        {t("discussNumbers")}
      </button>
      {chatOpen && <OwnerChat onClose={() => setChatOpen(false)} />}
      <HelpDialog open={helpOpen} onOpenChange={setHelpOpen} />
    </div>
  );
}
