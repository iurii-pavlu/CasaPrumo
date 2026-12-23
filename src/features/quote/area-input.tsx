"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { QUOTE_LIMITS } from "@/lib/quote-engine";
import { parseArea } from "./area";

/**
 * Quantity of a service sold by area (B-50): typed, not stepped. What the field shows is what the
 * quote prices: a key that would make it something else is refused, with the reason under the
 * field, and an emptied field goes back to the priced area when it is left.
 */
export function AreaInput({
  qty,
  name,
  onChange,
}: {
  qty: number;
  name: string;
  onChange: (qty: number) => void;
}) {
  const t = useTranslations("quote");
  const [text, setText] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const noteId = useId();
  return (
    <span className="flex flex-col gap-1 md:items-center">
      <span className="flex items-center gap-1.5">
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={text ?? String(qty)}
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            const area = parseArea(e.target.value);
            setRefused(area === "tooLarge" || area === "invalid");
            if (area === "tooLarge" || area === "invalid") return;
            setText(e.target.value);
            if (area !== "empty") onChange(area);
          }}
          onBlur={() => {
            setText(null);
            setRefused(false);
          }}
          aria-label={t("areaLabel", { name })}
          aria-invalid={refused || undefined}
          aria-describedby={noteId}
          className="min-h-11 w-16 rounded-md border border-input bg-card px-2 text-center text-base tabular-nums aria-invalid:border-destructive md:min-h-9 md:text-sm"
          data-testid="area"
        />
        <span className="text-xs text-muted-foreground">{t("squareMeter")}</span>
      </span>
      {refused ? (
        <span id={noteId} role="alert" className="text-[12px] text-destructive md:text-center">
          {t("areaLimit", { max: QUOTE_LIMITS.maxQty })}
        </span>
      ) : (
        <span id={noteId} className="text-[12px] text-muted-foreground md:text-center">
          {t("areaRounded")}
        </span>
      )}
    </span>
  );
}
