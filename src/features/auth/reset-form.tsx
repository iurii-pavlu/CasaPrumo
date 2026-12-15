"use client";

import { useId, useState, useTransition } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { MailCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { requestResetAction } from "./actions";
import { authInputClass } from "./auth-frame";

/**
 * Password reset request (S-29). The confirmation is the same whether or not
 * the address exists, so the screen never tells who has an account. Real
 * mode (B-08) e-mails a link to an active account; the demo sends nothing.
 */
export function ResetForm() {
  const t = useTranslations("auth.reset");
  const tLogin = useTranslations("auth.login");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<"invalid" | "rateLimited" | "failed" | null>(null);
  const [sent, setSent] = useState(false);
  const [pending, startTransition] = useTransition();
  const ids = { email: useId(), error: useId() };

  if (sent) {
    return (
      <div className="flex flex-col gap-4" data-testid="reset-sent">
        <div className="flex gap-3 rounded-xl bg-success-soft p-3 text-sm">
          <MailCheck className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
          <div className="flex flex-col gap-0.5">
            <span className="font-semibold">{t("sentTitle")}</span>
            <span>{t("sentBody")}</span>
          </div>
        </div>
        <Button asChild size="touch" variant="outline" className="w-full">
          <Link href="/login">{t("back")}</Link>
        </Button>
      </div>
    );
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.includes("@")) {
      setError("invalid");
      return;
    }
    startTransition(async () => {
      const result = await requestResetAction({ email });
      if (result.status === "rate_limited" || result.status === "error") {
        setError(result.status === "error" ? "failed" : "rateLimited");
        return;
      }
      setEmail("");
      setSent(true);
    });
  };

  return (
    <form method="post" onSubmit={submit} noValidate className="flex flex-col gap-4">
      <p className="text-sm text-ink-soft">{t("subtitle")}</p>
      <label htmlFor={ids.email} className="flex flex-col gap-1.5 text-sm font-semibold">
        {tLogin("email")}
        <input
          id={ids.email}
          type="email"
          autoComplete="username"
          inputMode="email"
          placeholder={tLogin("emailPlaceholder")}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setError(null);
          }}
          aria-invalid={error === "invalid"}
          aria-describedby={error ? ids.error : undefined}
          className={authInputClass}
        />
      </label>
      {error && (
        <p id={ids.error} role="alert" className="text-sm text-destructive">
          {error === "invalid" ? t("invalid") : tLogin(error)}
        </p>
      )}
      <Button type="submit" size="touch" className="w-full" disabled={pending}>
        {t("submit")}
      </Button>
      <Link
        href="/login"
        className="self-center text-sm font-semibold text-ink underline-offset-4 hover:underline"
      >
        {t("back")}
      </Link>
    </form>
  );
}
