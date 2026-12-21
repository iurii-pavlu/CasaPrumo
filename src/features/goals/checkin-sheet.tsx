"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import type { KeyResult } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { formatKrValue, parseCheckInValue } from "./logic";

export interface CheckIn {
  krId: string;
  value: number;
  confidence: number;
  comment: string;
}

interface Props {
  kr: KeyResult | null;
  onClose: () => void;
  onSave: (checkIn: CheckIn) => void | Promise<void>;
}

/** Weekly KR check-in: new value, confidence 1–10 and a comment (S-01, GUESS). */
export function CheckInSheet({ kr, onClose, onSave }: Props) {
  const t = useTranslations("goals.checkIn");
  const tKr = useTranslations("goals.kr");
  const locale = useLocale() as Locale;
  return (
    <Drawer
      open={kr !== null}
      onOpenChange={(open) => !open && onClose()}
      title={t("title")}
      description={kr ? kr.label[locale] : undefined}
    >
      {kr && (
        <CheckInForm
          key={kr.id}
          kr={kr}
          current={formatKrValue(kr, { yes: tKr("yes"), no: tKr("no") })}
          onSave={onSave}
        />
      )}
    </Drawer>
  );
}

function CheckInForm({
  kr,
  current,
  onSave,
}: {
  kr: KeyResult;
  current: string;
  onSave: (c: CheckIn) => void | Promise<void>;
}) {
  const t = useTranslations("goals.checkIn");
  const initial = kr.unit === "moneyCents" ? String(kr.current / 100) : String(kr.current);
  const [value, setValue] = useState(initial);
  const [confidence, setConfidence] = useState(kr.confidence ?? 7);
  const [saving, setSaving] = useState(false);
  const [comment, setComment] = useState("");
  const parsed = parseCheckInValue(kr, value);

  return (
    <form
      className="flex flex-col gap-4 text-[13px]"
      onSubmit={async (e) => {
        e.preventDefault();
        if (saving || (parsed === null && !kr.bound)) return;
        setSaving(true);
        try {
          await onSave({ krId: kr.id, value: kr.bound ? kr.current : (parsed ?? 0), confidence, comment });
        } finally {
          setSaving(false);
        }
      }}
    >
      <p className="text-ink-soft">{t("now", { value: current })}</p>
      {kr.bound ? (
        <p className="rounded-md bg-surface p-2 text-ink-soft" data-testid="checkin-bound">
          {t("bound")}
        </p>
      ) : kr.unit === "boolean" ? (
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={value === "1"}
            onChange={(e) => setValue(e.target.checked ? "1" : "0")}
            className="size-4 accent-primary"
          />
          {t("done")}
        </label>
      ) : (
        <label className="flex flex-col gap-1">
          <span>{kr.unit === "moneyCents" ? t("valueMoney") : t("value")}</span>
          <input
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-invalid={parsed === null}
            className="min-h-11 rounded-md border border-input bg-card px-2 text-base tabular-nums"
          />
          {parsed === null && <span className="text-destructive">{t("invalid")}</span>}
        </label>
      )}
      <label className="flex flex-col gap-1">
        <span>{t("confidence", { value: confidence })}</span>
        <input
          type="range"
          min={1}
          max={10}
          value={confidence}
          onChange={(e) => setConfidence(Number(e.target.value))}
          className="min-h-11 accent-primary"
        />
      </label>
      <label className="flex flex-col gap-1">
        <span>{t("comment")}</span>
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          rows={3}
          placeholder={t("commentPlaceholder")}
          className="rounded-md border border-input bg-card p-2"
        />
      </label>
      <Button
        type="submit"
        disabled={saving || (parsed === null && !kr.bound)}
        className="min-h-11 font-semibold"
        data-testid="checkin-save"
      >
        {t("save")}
      </Button>
    </form>
  );
}
