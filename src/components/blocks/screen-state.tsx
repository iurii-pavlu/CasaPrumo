"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export type ForcedState = "loading" | "empty" | "error";

/** `?state=loading|empty|error` forces a state so the owner and Playwright can review it. */
export function useForcedState(): ForcedState | null {
  const value = useSearchParams().get("state");
  return value === "loading" || value === "empty" || value === "error" ? value : null;
}

interface Props {
  /** Skeleton in the final layout. */
  skeleton: React.ReactNode;
  /** One sentence on why it is empty + one primary action. */
  empty: { text: string; action?: { label: string; onClick?: () => void } };
  /** True when the real data is empty. */
  isEmpty?: boolean;
  /** Screen-specific error sentence; defaults to "Не удалось загрузить". */
  errorText?: string;
  children: React.ReactNode;
}

/**
 * Loading / empty / error wrapper (docs/03_screens.md §1). The content renders at once,
 * also in the server HTML, so the first paint is the real screen (A-37b: LCP on a slow phone);
 * `?state=loading` shows the skeleton for review and tests.
 */
export function ScreenState({ skeleton, empty, isEmpty = false, errorText, children }: Props) {
  const t = useTranslations("blocks.screenState");
  const forced = useForcedState();
  const [retried, setRetried] = useState(false);

  if (forced === "loading") {
    return (
      <div aria-busy="true" aria-label={t("loading")} data-state="loading">
        {skeleton}
      </div>
    );
  }
  if (forced === "error" && !retried) {
    return (
      <Card role="alert" className="items-start p-4" data-state="error">
        <p className="text-sm">{errorText ?? t("error")}</p>
        <Button variant="outline" size="sm" onClick={() => setRetried(true)}>
          {t("retry")}
        </Button>
      </Card>
    );
  }
  if (forced === "empty" || isEmpty) {
    return (
      <Card className="items-start p-4" data-state="empty">
        <p className="text-sm text-muted-foreground">{empty.text}</p>
        {empty.action && (
          <Button size="sm" onClick={empty.action.onClick}>
            {empty.action.label}
          </Button>
        )}
      </Card>
    );
  }
  return children;
}

/** Grey placeholder block for skeletons. */
export function SkeletonBlock({ className }: { className?: string }) {
  return <div className={`animate-pulse rounded-xl bg-[#E1E6EA] ${className ?? "h-24"}`} />;
}
