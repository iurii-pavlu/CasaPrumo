"use client";

import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CardLabel } from "@/components/ui/card";
import type { Locale } from "@/i18n/config";
import { roundTripM } from "@/lib/fuel";
import { kmText, mapsRouteUrl, parseKm } from "./travel-distance";
import { saveTravelDistanceAction } from "./travel-actions";

/**
 * The order's distance one way from the fuel settings' origin (B-49b). Under
 * the field the round trip the margin counts, so nobody enters it twice.
 */
export function TravelDistanceField({
  orderNumber,
  origin,
  metres,
  destination,
  readOnly = false,
}: {
  orderNumber: string;
  origin: string;
  metres: number | null;
  destination: string | null;
  /** A paid order, seen by the manager: only the owner changes the distance. */
  readOnly?: boolean;
}) {
  const t = useTranslations("orders.drawer.travel");
  const locale = useLocale() as Locale;
  const router = useRouter();
  const opened = metres === null ? "" : kmText(metres, locale);
  const [text, setText] = useState(opened);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const parsed = parseKm(text);

  const save = () => {
    if (parsed === undefined) {
      setError(t("invalid"));
      return;
    }
    setError(null);
    start(async () => {
      const result = await saveTravelDistanceAction(orderNumber, parsed);
      if (result.status === "ok") {
        toast(t("saved"));
        router.refresh();
      } else if (result.status === "unchanged") toast(t("unchanged"));
      else if (result.status === "invalid") setError(t("invalid"));
      else if (result.status === "demo") toast(t("demo"));
      else if (result.status === "paid_owner_only") setError(t("paidOwnerOnly"));
      else
        setError(t(result.status === "forbidden" || result.status === "signed_out" ? "forbidden" : "failed"));
    });
  };

  return (
    <div className="flex flex-col gap-1.5 border-t border-border pt-3" data-testid="travel-distance">
      <CardLabel>{t("title")}</CardLabel>
      <label className="flex flex-col gap-1">
        <span className="text-ink-soft">{t("label")}</span>
        <div className="flex gap-2">
          <input
            className="min-h-11 w-full rounded-md border border-input bg-card px-2 tabular-nums"
            inputMode="decimal"
            value={text}
            readOnly={readOnly}
            onChange={(e) => setText(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `travel-${orderNumber}-error` : undefined}
          />
          {!readOnly && (
            <Button
              variant="outline"
              className="min-h-11 shrink-0"
              onClick={save}
              disabled={pending || text === opened}
            >
              {t("save")}
            </Button>
          )}
        </div>
      </label>
      {readOnly && (
        <span className="text-xs text-ink-soft" data-testid="travel-paid-locked">
          {t("paidOwnerOnly")}
        </span>
      )}
      {error ? (
        <span id={`travel-${orderNumber}-error`} className="text-xs text-destructive" role="alert">
          {error}
        </span>
      ) : (
        <span className="text-xs text-ink-soft" data-testid="travel-round-trip">
          {typeof parsed === "number"
            ? t("roundTrip", { km: kmText(roundTripM(parsed), locale) })
            : t("from", { origin })}
        </span>
      )}
      <a
        className="text-xs font-medium text-primary underline-offset-2 hover:underline"
        href={mapsRouteUrl(origin, destination)}
        target="_blank"
        rel="noopener noreferrer"
      >
        {destination ? t("map") : t("mapNoAddress")}
      </a>
    </div>
  );
}
