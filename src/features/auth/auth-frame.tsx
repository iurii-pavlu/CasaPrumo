"use client";

import Image from "next/image";
import { useTranslations } from "next-intl";
import { LocaleSwitch } from "@/components/common/locale-switch";

/**
 * Frame of the sign-in screens (S-29): logo, language switch, one card and,
 * when given, a note under it (the demo's, or what is not checked yet). No
 * shell and no demo data: these pages show nothing private.
 */
export function AuthFrame({
  title,
  note,
  children,
}: {
  title: string;
  note?: string | null;
  children: React.ReactNode;
}) {
  const t = useTranslations("auth");
  return (
    <main className="flex min-h-dvh flex-col items-center bg-page px-4 pt-[max(2.5rem,env(safe-area-inset-top))] pb-8 text-ink md:justify-center md:pt-8">
      <div className="flex w-full max-w-sm flex-col gap-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Image
              src="/icons/icon-192.png"
              alt=""
              width={40}
              height={40}
              className="rounded-[10px]"
              priority
            />
            <span className="text-sm font-bold tracking-[0.12em]">{t("brand")}</span>
          </div>
          <LocaleSwitch />
        </div>
        <section className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-5 shadow-sm">
          <h1 className="text-xl font-bold">{title}</h1>
          {children}
        </section>
        {note && (
          <p className="text-xs text-muted-foreground" data-testid="auth-note">
            {note}
          </p>
        )}
      </div>
    </main>
  );
}

/** Text field of the sign-in forms: label above, 48 px tall for phones. */
export const authInputClass =
  "min-h-12 w-full rounded-xl border border-border-strong bg-card px-3.5 text-base text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive";
