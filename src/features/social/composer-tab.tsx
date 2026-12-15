"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Card, CardLabel } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { socialNetworks, type SocialAccount, type SocialMedia, type SocialNetworkId } from "@/demo/social";
import type { Locale } from "@/i18n/config";
import { cn } from "@/lib/utils";
import {
  canSaveDraft,
  canSchedule,
  checkComposer,
  textLength,
  textLimit,
  type ComposerErrorCode,
  type ComposerForm,
  type ComposerWarningCode,
} from "./logic";
import { NetworkDot } from "./parts";

const field = "min-h-11 w-full rounded-md border border-input bg-card px-2 text-[13px] md:min-h-9";

interface Props {
  accounts: readonly SocialAccount[];
  /** Photos and clips from jobs that a post can attach. */
  media: readonly SocialMedia[];
  /** São Paulo "YYYY-MM-DDTHH:mm" of the demo clock. */
  now: string;
  defaultDate: string;
  /** Owner only today (`canComposePosts`); the manager sees the form read-only. */
  canCompose: boolean;
  onSave: (form: ComposerForm, mode: "draft" | "schedule") => void;
}

const emptyForm = (date: string): ComposerForm => ({
  networks: [],
  text: "",
  mediaIds: [],
  date,
  time: "18:30",
});

/** Новый пост (S-18): networks, PT-BR text, media from jobs, time, live per-network warnings. */
export function ComposerTab({ accounts, media: socialMedia, now, defaultDate, canCompose, onSave }: Props) {
  const t = useTranslations("social.compose");
  const tNet = useTranslations("social.networks");
  const tKinds = useTranslations("social.mediaKinds");
  const locale = useLocale() as Locale;
  const [form, setForm] = useState<ComposerForm>(() => emptyForm(defaultDate));
  const [tried, setTried] = useState(false);

  const check = checkComposer(form, socialMedia, accounts, now);
  const update = (patch: Partial<ComposerForm>) => setForm((f) => ({ ...f, ...patch }));
  const toggle = <K extends "networks" | "mediaIds">(key: K, id: ComposerForm[K][number]) =>
    setForm((f) => {
      const list = f[key] as string[];
      return { ...f, [key]: list.includes(id) ? list.filter((x) => x !== id) : [...list, id] };
    });

  const submit = (mode: "draft" | "schedule") => {
    setTried(true);
    if (mode === "schedule" ? !canSchedule(check) : !canSaveDraft(check)) return;
    onSave(form, mode);
    setForm(emptyForm(defaultDate));
    setTried(false);
  };

  // Before the first press only the facts that depend on a choice show, not "fill in the text".
  const visibleErrors = tried
    ? check.errors
    : check.errors.filter(
        (e) => !["noNetwork", "emptyText", "mediaRequired", "videoRequired"].includes(e.code),
      );
  const issueText = (code: ComposerErrorCode | ComposerWarningCode, network?: SocialNetworkId) =>
    network
      ? t(`issues.${code}`, { network: tNet(network), limit: textLimit[network] })
      : t(`issues.${code}`);

  return (
    <Card className="gap-4 p-4" data-testid="social-composer">
      {!canCompose && (
        <p
          className="rounded-md bg-muted px-3 py-2 text-[13px] text-ink-soft"
          data-testid="composer-read-only"
        >
          {t("readOnly")}
        </p>
      )}
      <fieldset disabled={!canCompose} className="flex flex-col gap-4 text-[13px] disabled:opacity-70">
        <div className="flex flex-col gap-2">
          <CardLabel>{t("networks")}</CardLabel>
          <div className="flex flex-wrap gap-2">
            {socialNetworks.map((id) => (
              <label
                key={id}
                className={cn(
                  "flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-3 md:min-h-9",
                  form.networks.includes(id) ? "border-primary bg-accent-soft" : "border-border bg-card",
                )}
              >
                <input
                  type="checkbox"
                  checked={form.networks.includes(id)}
                  onChange={() => toggle("networks", id)}
                  className="size-4"
                />
                <NetworkDot network={id} />
                {tNet(id)}
              </label>
            ))}
          </div>
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("text")}</span>
          <textarea
            value={form.text}
            onChange={(e) => update({ text: e.target.value })}
            rows={5}
            lang="pt-BR"
            placeholder={t("textPlaceholder")}
            className="w-full rounded-md border border-input bg-card p-2 text-[13px]"
          />
          {form.networks.length > 0 && (
            <span
              className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums"
              data-testid="char-counts"
            >
              {socialNetworks
                .filter((id) => form.networks.includes(id))
                .map((id) => (
                  <span
                    key={id}
                    className={cn(textLength(form.text) > textLimit[id] && "font-semibold text-destructive")}
                  >
                    {tNet(id)}: {textLength(form.text)} / {textLimit[id]}
                  </span>
                ))}
            </span>
          )}
        </label>

        <div className="flex flex-col gap-2">
          <CardLabel>{t("media")}</CardLabel>
          <ul className="flex flex-col gap-1">
            {socialMedia.map((m) => (
              <li key={m.id}>
                <label className="flex min-h-11 cursor-pointer items-center gap-2 md:min-h-8">
                  <input
                    type="checkbox"
                    checked={form.mediaIds.includes(m.id)}
                    onChange={() => toggle("mediaIds", m.id)}
                    className="size-4"
                  />
                  <span>
                    {tKinds(m.kind)} · {m.label[locale]} · {m.orderNumber}
                    {!m.clientConsent && (
                      <span className="ml-1 text-xs text-destructive">· {t("noConsentTag")}</span>
                    )}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <span className="text-xs text-muted-foreground">{t("mediaNote")}</span>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:max-w-sm">
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("date")}</span>
            <input
              type="date"
              value={form.date}
              onChange={(e) => update({ date: e.target.value })}
              className={field}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("time")}</span>
            <input
              type="time"
              value={form.time}
              onChange={(e) => update({ time: e.target.value })}
              className={field}
            />
          </label>
        </div>

        {(visibleErrors.length > 0 || check.warnings.length > 0) && (
          <ul className="flex flex-col gap-1" data-testid="composer-issues">
            {visibleErrors.map((e) => (
              <li
                key={`${e.code}-${e.network ?? ""}`}
                className="rounded-md bg-[#FDECEC] px-3 py-1.5 text-destructive"
                data-testid="composer-error"
              >
                {issueText(e.code, e.network)}
              </li>
            ))}
            {check.warnings.map((w) => (
              <li
                key={`${w.code}-${w.network ?? ""}`}
                className="rounded-md bg-warning-soft px-3 py-1.5 text-warning"
                data-testid="composer-warning"
              >
                {issueText(w.code, w.network)}
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={() => submit("schedule")} data-testid="schedule-post">
            {t("schedule")}
          </Button>
          <Button type="button" variant="outline" onClick={() => submit("draft")} data-testid="save-draft">
            {t("saveDraft")}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t("prototypeNote")}</p>
      </fieldset>
    </Card>
  );
}
