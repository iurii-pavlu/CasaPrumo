"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import { photoConsentAnswers, type PhotoConsentAnswer } from "@/features/photo-consent/consent";
import { cn } from "@/lib/utils";

interface Props {
  /** The recorded answer; null while nobody asked. */
  answer: PhotoConsentAnswer | null;
  /** The client declined at the office: shown, not asked again. */
  locked: boolean;
  disabled: boolean;
  onAnswer: (answer: PhotoConsentAnswer) => void;
}

/**
 * «May we show the photos?» before Finish (C-03, S-26): the phrase to say to
 * the client, always in Portuguese, and the two answers. Nothing is chosen
 * until the installer taps what the client said, so an unasked client is never
 * written down as asked; without an answer the photos stay private and Finish
 * works as before. A client who declined at the office is not asked again: the
 * card says so, and only the owner or a manager changes that answer.
 */
export function PhotoConsentQuestion({ answer, locked, disabled, onAnswer }: Props) {
  const t = useTranslations("installer.photoConsent");
  const id = useId();
  if (locked)
    return (
      <div
        className="flex flex-col gap-1 rounded-[10px] bg-surface p-2.5"
        data-testid="photo-consent"
        data-answer={answer ?? "none"}
        data-locked="true"
      >
        <b className="font-semibold">{t("declined")}</b>
        <span className="text-xs text-ink-soft">{t("declinedHint")}</span>
      </div>
    );
  return (
    <div
      role="radiogroup"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-hint`}
      className="flex flex-col gap-2 rounded-[10px] bg-surface p-2.5"
      data-testid="photo-consent"
      data-answer={answer ?? "none"}
    >
      <b id={`${id}-title`} className="font-semibold">
        {t("title")}
      </b>
      <q lang="pt-BR" className="text-[12.5px] text-ink-soft">
        {t("ask")}
      </q>
      {photoConsentAnswers.map((option) => (
        <label
          key={option}
          className={cn(
            "flex min-h-12 items-center gap-2.5 rounded-[10px] border border-border bg-card px-3",
            answer === option && "border-primary bg-accent-soft font-semibold",
          )}
        >
          <input
            type="radio"
            name={`${id}-answer`}
            className="size-5 accent-primary"
            checked={answer === option}
            disabled={disabled}
            onChange={() => onAnswer(option)}
          />
          {t(`answers.${option}`)}
        </label>
      ))}
      <span id={`${id}-hint`} className="text-xs text-muted-foreground">
        {t(answer === null ? "notAsked" : "saved")}
      </span>
    </div>
  );
}
