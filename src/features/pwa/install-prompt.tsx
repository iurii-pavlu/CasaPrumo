"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { INSTALL_DISMISSED_KEY, installMode, isIos } from "./logic";

/** Chrome's install event (not in the TypeScript DOM types). */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
const notify = () => listeners.forEach((l) => l());

/** Browser facts as one stable string: standalone, iOS, dismissal time. */
function envSnapshot(): string {
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const ios = isIos(navigator.userAgent, navigator.maxTouchPoints);
  return JSON.stringify([standalone, ios, window.localStorage.getItem(INSTALL_DISMISSED_KEY)]);
}

/**
 * «Установить Casa Prumo» (A-35): a small card over the bottom bar. Uses the
 * browser's own install dialog where it offers one (Android Chrome over HTTPS
 * or localhost), the Share hint on iPhone, and stays hidden 14 days after
 * «Не сейчас» and whenever the app already runs installed.
 */
export function InstallPrompt({ className }: { className?: string }) {
  const t = useTranslations("pwa.install");
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const env = useSyncExternalStore(subscribe, envSnapshot, () => null);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setInstallEvent(null);
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (env === null) return null;
  const [standalone, ios, dismissedAt] = JSON.parse(env) as [boolean, boolean, string | null];
  const mode = installMode({
    standalone,
    ios,
    dismissedAt,
    hasInstallEvent: installEvent !== null,
    now: new Date(),
  });
  if (mode === null) return null;

  const dismiss = () => {
    window.localStorage.setItem(INSTALL_DISMISSED_KEY, new Date().toISOString());
    notify();
  };
  const install = async () => {
    if (!installEvent) return;
    await installEvent.prompt();
    const { outcome } = await installEvent.userChoice;
    setInstallEvent(null);
    if (outcome === "dismissed") dismiss();
  };

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-labelledby="install-prompt-title"
      data-testid="install-prompt"
      className={cn(
        "fixed inset-x-3 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-40 flex gap-3 rounded-2xl border border-border bg-card p-3.5 text-ink shadow-[0_12px_32px_rgba(16,28,40,0.22)] md:inset-x-auto md:right-6 md:bottom-6 md:w-[360px]",
        className,
      )}
    >
      <Image
        src="/icons/icon-192.png"
        alt=""
        width={44}
        height={44}
        className="size-11 shrink-0 rounded-[10px]"
      />
      <div className="flex flex-1 flex-col gap-2">
        <div className="flex flex-col gap-0.5">
          <span id="install-prompt-title" className="text-sm font-bold">
            {t("title")}
          </span>
          <span className="text-sm text-ink-soft">{mode === "ios-hint" ? t("iosBody") : t("body")}</span>
        </div>
        <div className="flex gap-2">
          {mode === "prompt" ? (
            <>
              <Button size="sm" onClick={install}>
                {t("install")}
              </Button>
              <Button size="sm" variant="ghost" onClick={dismiss}>
                {t("later")}
              </Button>
            </>
          ) : (
            <Button size="sm" variant="outline" onClick={dismiss}>
              {t("gotIt")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
