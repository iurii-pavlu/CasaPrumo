"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDemoRole } from "@/components/shell/demo-role";
import { homeFor } from "@/lib/permissions";
import { authInputClass } from "./auth-frame";

/** Only digits, at most six: what an authenticator app shows. */
export function normalizeCode(value: string): string {
  return value.replace(/\D/g, "").slice(0, 6);
}

/**
 * Second step for every user (S-29, BACKEND.md §7: TOTP from an authenticator
 * app such as Google Authenticator, mandatory for all roles). Static: any six digits pass and nothing is sent. Shows
 * the «Новое устройство» notice the real login raises for an unknown device.
 */
export function TwoFactorForm() {
  const t = useTranslations("auth.twoFactor");
  const router = useRouter();
  const [role] = useDemoRole();
  const [code, setCode] = useState("");
  const [error, setError] = useState(false);
  const ids = { code: useId(), error: useId() };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (code.length !== 6) {
      setError(true);
      return;
    }
    setCode("");
    router.push(homeFor(role));
  };

  return (
    <form method="post" onSubmit={submit} noValidate className="flex flex-col gap-4">
      <p className="text-sm text-ink-soft">{t("subtitle")}</p>
      <div
        role="note"
        className="flex gap-3 rounded-xl bg-warning-soft p-3 text-sm"
        data-testid="new-device-notice"
      >
        <ShieldAlert className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
        <div className="flex flex-col gap-0.5">
          <span className="font-semibold">{t("newDeviceTitle")}</span>
          <span>{t("newDeviceBody")}</span>
        </div>
      </div>
      <label htmlFor={ids.code} className="flex flex-col gap-1.5 text-sm font-semibold">
        {t("code")}
        <input
          id={ids.code}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => {
            setCode(normalizeCode(e.target.value));
            setError(false);
          }}
          aria-invalid={error}
          aria-describedby={error ? ids.error : undefined}
          className={`${authInputClass} text-center text-2xl font-semibold tracking-[0.4em]`}
        />
      </label>
      {error && (
        <p id={ids.error} role="alert" className="text-sm text-destructive">
          {t("invalid")}
        </p>
      )}
      <Button type="submit" size="touch" className="w-full">
        {t("submit")}
      </Button>
      <Link
        href="/login"
        className="self-center text-sm font-semibold text-ink underline-offset-4 hover:underline"
      >
        {t("otherUser")}
      </Link>
    </form>
  );
}
