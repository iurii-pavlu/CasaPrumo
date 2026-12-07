"use client";

import { useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { setLocale } from "@/i18n/actions";
import type { Locale } from "@/i18n/config";
import { cn } from "@/lib/utils";

export function useSwitchLocale() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const switchTo = (locale: Locale) =>
    startTransition(async () => {
      await setLocale(locale);
      router.refresh();
    });
  return { switchTo, pending };
}

/** Segmented RU | PT switch used in the owner shell. */
export function LocaleSwitch({ className }: { className?: string }) {
  const t = useTranslations("common");
  const current = useLocale();
  const { switchTo, pending } = useSwitchLocale();
  const options: { locale: Locale; label: string }[] = [
    { locale: "ru", label: t("languageRu") },
    { locale: "pt-BR", label: t("languagePt") },
  ];
  return (
    <div role="group" aria-label={t("language")} className={cn("flex gap-1", className)}>
      {options.map((o) => {
        const active = o.locale === current;
        return (
          <button
            key={o.locale}
            type="button"
            aria-pressed={active}
            disabled={pending}
            onClick={() => !active && switchTo(o.locale)}
            className={cn(
              "min-h-8 rounded-md border px-2.5 text-xs font-semibold",
              active ? "border-ink bg-ink text-white" : "border-border-strong bg-card text-ink",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
