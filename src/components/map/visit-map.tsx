"use client";

import { useCallback, useEffect, useState, type ComponentType } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { VisitMapCanvasProps } from "./visit-map-canvas";

export type { MapLine, MapPin } from "./visit-map-canvas";

type Props = Pick<VisitMapCanvasProps, "pins" | "lines" | "selectedId" | "onSelect"> & {
  className?: string;
};

/**
 * Visits on a map (MAP-2; MapLibre with OpenFreeMap, docs/adr/0017-map.md). The map library loads
 * only when this block is on the screen, after the page itself, so no other screen gets heavier.
 * The map service gives no guarantee: when it does not load, the block says so and the list of
 * visits next to it, with its addresses and navigator links, stays as it is.
 */
export function VisitMap({ className, ...map }: Props) {
  const t = useTranslations("visitMap");
  const [Canvas, setCanvas] = useState<ComponentType<VisitMapCanvasProps> | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const fail = useCallback(() => setFailed(true), []);

  useEffect(() => {
    let gone = false;
    import("./visit-map-canvas").then(
      (mod) => !gone && setCanvas(() => mod.VisitMapCanvas),
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
    };
  }, [attempt]);

  return (
    <div
      className={cn("relative overflow-hidden rounded-xl border border-border bg-surface", className)}
      data-testid="visit-map"
      data-map={failed ? "failed" : Canvas ? "ready" : "loading"}
    >
      {failed ? (
        <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-sm">
          <p>{t("failed")}</p>
          <Button
            variant="outline"
            size="touch"
            onClick={() => {
              setFailed(false);
              setAttempt((n) => n + 1);
            }}
          >
            {t("retry")}
          </Button>
        </div>
      ) : Canvas ? (
        <Canvas
          {...map}
          onFail={fail}
          labels={{ title: t("title"), zoomIn: t("zoomIn"), zoomOut: t("zoomOut"), credits: t("credits") }}
        />
      ) : (
        <p className="flex h-full items-center justify-center text-sm text-muted-foreground">
          {t("loading")}
        </p>
      )}
    </div>
  );
}
