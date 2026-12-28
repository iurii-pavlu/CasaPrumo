"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { MessageSquare } from "lucide-react";
import { MapBackground } from "@/components/common/map-background";
import { homeFor } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { CityTabs } from "./city-tabs";
import { ChatProvider, useChat } from "./chat-context";
import { useDemoRole } from "./demo-role";
import { HelpDialog } from "./help-dialog";
import { MobileTabBar } from "./mobile-tab-bar";
import { OwnerChat } from "./owner-chat";
import { OwnerFooter } from "./owner-footer";
import { OwnerHeader } from "./owner-header";
import { usePlainView } from "./plain-view";
import { SectionGate } from "./section-gate";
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
 * Keyboard: F1 help, F2 chat, V plain view, Esc close then back to the role's home.
 */
export function OwnerShell({ children }: { children: React.ReactNode }) {
  return (
    <ChatProvider>
      <ShellFrame>{children}</ShellFrame>
    </ChatProvider>
  );
}

function ShellFrame({ children }: { children: React.ReactNode }) {
  const t = useTranslations("shell");
  const router = useRouter();
  const active = useActiveSection();
  const [role] = useDemoRole();
  const chat = useChat();
  const chatOpen = chat.open;
  const [helpOpen, setHelpOpen] = useState(false);
  const [plainView, togglePlainView] = usePlainView();
  // Accountants have no AI chat (docs/03_screens.md §8).
  const chatAllowed = role !== "accountant";

  const close = useCallback(() => {
    if (chatOpen) chat.close();
    else if (`/${active}` !== homeFor(role)) router.push(homeFor(role));
  }, [chatOpen, chat, active, role, router]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Radix dialogs handle their own Esc; leave them alone.
      if (document.querySelector('[role="dialog"][data-state="open"]')) return;
      if (e.key === "F1") {
        e.preventDefault();
        setHelpOpen(true);
      } else if (e.key === "F2") {
        e.preventDefault();
        if (chatAllowed) chat.toggle();
      } else if (e.key === "Escape") {
        // A Radix layer that just closed on this Esc marks it handled; don't also leave the page.
        if (!e.defaultPrevented) close();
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
  }, [close, togglePlainView, chat, chatAllowed]);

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
          <main className="flex-1 px-4 pt-5 pb-28 md:px-6 md:pb-6">
            <SectionGate>{children}</SectionGate>
          </main>
          <OwnerFooter
            plainView={plainView}
            onHelp={() => setHelpOpen(true)}
            onToggleChat={chat.toggle}
            onTogglePlainView={togglePlainView}
            onClose={close}
          />
        </div>
      </div>

      {chatAllowed && (
        <button
          type="button"
          onClick={chat.toggle}
          aria-expanded={chatOpen}
          aria-label={t("discussNumbers")}
          className="fixed right-4 bottom-[5.5rem] z-30 flex size-14 items-center justify-center gap-2 rounded-full bg-primary text-sm font-semibold text-white shadow-[0_8px_20px_rgba(16,28,40,0.3)] md:right-8 md:bottom-20 md:size-auto md:min-h-12 md:px-4"
        >
          <MessageSquare className="size-5 md:size-4" aria-hidden="true" />
          <span className="hidden md:inline">{t("discussNumbers")}</span>
        </button>
      )}
      {chatOpen && chatAllowed && <OwnerChat key={active} section={active} />}
      <MobileTabBar />
      <HelpDialog open={helpOpen} onOpenChange={setHelpOpen} />
    </div>
  );
}
