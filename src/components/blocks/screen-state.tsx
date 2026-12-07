"use client";

import { useEffect, useState } from "react";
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

const FIRST_OPEN_MS = 300;

/**
 * Loading / empty / error wrapper (docs/03_screens.md §1). Shows the skeleton
 * for ~300 ms on first open so the state is visible in the prototype.
 */
export function ScreenState({ skeleton, empty, isEmpty = false, errorText, children }: Props) {
  const t = useTranslations("blocks.screenState");
  const forced = useForcedState();
  const [warmingUp, setWarmingUp] = useState(true);
  const [retried, setRetried] = useState(false);

  useEffect(() => {
    const id = window.setTimeout(() => setWarmingUp(false), FIRST_OPEN_MS);
    return () => window.clearTimeout(id);
  }, []);

  if (forced === "loading" || (warmingUp && forced === null)) {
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
