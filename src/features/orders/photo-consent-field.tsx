"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CardLabel } from "@/components/ui/card";
import {
  consentAnswer,
  officeConsentVias,
  photoConsentAnswers,
  type OfficeConsentVia,
  type PhotoConsent,
  type PhotoConsentAnswer,
} from "@/features/photo-consent/consent";
import { formatDate } from "@/lib/dates";
import { setPhotoConsentAction } from "./photo-consent-actions";

/**
 * «Фото в портфолио и соцсетях» in the order drawer (C-03): the client's answer
 * in force with who recorded it, when and how, and «Изменить» for the owner and
 * a manager, who say how the client answered. No record reads as «нет».
 */
export function PhotoConsentField({
  orderNumber,
  consent,
  readOnly,
}: {
  orderNumber: string;
  consent: PhotoConsent | null;
  readOnly: boolean;
}) {
  const t = useTranslations("orders.drawer.photoConsent");
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<PhotoConsentAnswer | null>(null);
  const [via, setVia] = useState<OfficeConsentVia | "">("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const current = consentAnswer(consent);

  const close = () => {
    setOpen(false);
    setAnswer(null);
    setVia("");
    setError(null);
  };

  const save = () => {
    if (!answer || !via) return;
    setError(null);
    start(async () => {
      const { status } = await setPhotoConsentAction({ orderNumber, answer, via }).catch(() => ({
        status: "error" as const,
      }));
      if (status === "ok" || status === "unchanged" || status === "demo") {
        toast(t(`result.${status}`));
        close();
        if (status === "ok") router.refresh();
        return;
      }
      setError(t(status === "forbidden" || status === "signed_out" ? "forbidden" : "failed"));
    });
  };

  return (
    <div
      className="flex flex-col gap-1.5 border-t border-border pt-3"
      data-testid="order-photo-consent"
      data-answer={consent?.answer ?? "none"}
    >
      <CardLabel>{t("title")}</CardLabel>
      <div className="flex items-center justify-between gap-3">
        <span className="flex flex-col">
          <b className="font-semibold">{t(`answers.${current}`)}</b>
          <span className="text-xs text-ink-soft">
            {consent
              ? t("record", {
                  date: formatDate(consent.answeredOn),
                  via: t(`via.${consent.via}`),
                  name: consent.recordedBy,
                })
              : t("notAsked")}
          </span>
        </span>
        {!readOnly && !open && (
          <Button variant="outline" className="min-h-11 shrink-0" onClick={() => setOpen(true)}>
            {t("change")}
          </Button>
        )}
      </div>
      {open && (
        <div className="flex flex-col gap-2 rounded-lg bg-surface p-3">
          <fieldset className="flex flex-col gap-1" disabled={pending}>
            <legend className="text-ink-soft">{t("question")}</legend>
            {photoConsentAnswers.map((option) => (
              <label key={option} className="flex min-h-11 items-center gap-2">
                <input
                  type="radio"
                  name={`${id}-answer`}
                  className="size-4 accent-primary"
                  checked={answer === option}
                  onChange={() => setAnswer(option)}
                />
                {t(`answers.${option}`)}
              </label>
            ))}
          </fieldset>
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("how")}</span>
            <select
              value={via}
              disabled={pending}
              onChange={(e) => setVia(e.target.value as OfficeConsentVia | "")}
              className="min-h-11 rounded-md border border-input bg-card px-2"
            >
              <option value="">{t("choose")}</option>
              {officeConsentVias.map((option) => (
                <option key={option} value={option}>
                  {t(`via.${option}`)}
                </option>
              ))}
            </select>
          </label>
          {current === "anonymous" && answer === "no" && (
            <span className="text-xs text-ink-soft">{t("withdrawn")}</span>
          )}
          {error && (
            <span className="text-xs text-destructive" role="alert">
              {error}
            </span>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" className="min-h-11" onClick={close} disabled={pending}>
              {t("cancel")}
            </Button>
            <Button className="min-h-11" onClick={save} disabled={pending || !answer || !via}>
              {t("save")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
