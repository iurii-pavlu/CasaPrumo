"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { CircleCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { acceptInvitationAction, resetPasswordAction } from "./actions";
import { authInputClass } from "./auth-frame";

const PASSWORD_MIN = 10;
const PASSWORD_MAX = 128;

type FormError = "length" | "mismatch" | "invalidLink" | "rateLimited" | "failed";

/** The token from `#token=…`: in the fragment, so it never reaches a server log or a Referer. */
function tokenFromHash(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("token");
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

/**
 * New password from the e-mailed link (S-29, B-08), or the first password
 * from an invitation link (`purpose="invite"`, B-12). Reads the token once and
 * removes it from the address bar and history. The server uses the link up
 * and stores the password; a reset also signs the person out on every
 * device, an invitation makes the person active.
 */
export function NewPasswordForm({ purpose = "reset" }: { purpose?: "reset" | "invite" }) {
  const t = useTranslations(purpose === "invite" ? "auth.invite" : "auth.newPassword");
  const tLogin = useTranslations("auth.login");
  // undefined: not read yet (server render); null: the address has no valid link.
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<FormError | null>(null);
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();
  const password = useRef<HTMLInputElement>(null);
  const repeat = useRef<HTMLInputElement>(null);
  const ids = { password: useId(), repeat: useId(), error: useId() };

  useEffect(() => {
    const found = tokenFromHash(window.location.hash);
    if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
    // The fragment exists only in the browser: read once after hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setToken(found);
  }, []);

  if (done) {
    return (
      <div className="flex flex-col gap-4" data-testid="password-changed">
        <div className="flex gap-3 rounded-xl bg-success-soft p-3 text-sm">
          <CircleCheck className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
          <div className="flex flex-col gap-0.5">
            <span className="font-semibold">{t("doneTitle")}</span>
            <span>{t("doneBody")}</span>
          </div>
        </div>
        <Button asChild size="touch" className="w-full">
          <Link href="/login">{t("toLogin")}</Link>
        </Button>
      </div>
    );
  }

  if (token === null || error === "invalidLink") {
    return (
      <div className="flex flex-col gap-4" data-testid="reset-link-invalid">
        <p role="alert" className="text-sm">
          {t("invalidLink")}
        </p>
        <Button asChild size="touch" className="w-full">
          <Link href={purpose === "invite" ? "/login" : "/reset"}>{t("newLink")}</Link>
        </Button>
      </div>
    );
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const first = password.current?.value ?? "";
    const second = repeat.current?.value ?? "";
    if (first.length < PASSWORD_MIN || first.length > PASSWORD_MAX) {
      setError("length");
      return;
    }
    if (first !== second) {
      setError("mismatch");
      return;
    }
    if (!token) return;
    if (password.current) password.current.value = "";
    if (repeat.current) repeat.current.value = "";
    setError(null);
    startTransition(async () => {
      const action = purpose === "invite" ? acceptInvitationAction : resetPasswordAction;
      const result = await action({ token, password: first });
      if (result.status === "ok" || result.status === "demo") setDone(true);
      else if (result.status === "invalid_token") setError("invalidLink");
      else if (result.status === "weak_password") setError("length");
      else setError(result.status === "rate_limited" ? "rateLimited" : "failed");
    });
  };

  const message = (e: FormError) =>
    e === "rateLimited" || e === "failed"
      ? tLogin(e)
      : e === "length"
        ? t("length", { min: PASSWORD_MIN, max: PASSWORD_MAX })
        : t(e);

  return (
    <form method="post" onSubmit={submit} noValidate className="flex flex-col gap-4">
      <p className="text-sm text-ink-soft">{t("subtitle", { min: PASSWORD_MIN })}</p>
      <label htmlFor={ids.password} className="flex flex-col gap-1.5 text-sm font-semibold">
        {t("password")}
        <input
          id={ids.password}
          ref={password}
          type="password"
          autoComplete="new-password"
          aria-invalid={error === "length"}
          aria-describedby={error ? ids.error : undefined}
          className={authInputClass}
        />
      </label>
      <label htmlFor={ids.repeat} className="flex flex-col gap-1.5 text-sm font-semibold">
        {t("repeat")}
        <input
          id={ids.repeat}
          ref={repeat}
          type="password"
          autoComplete="new-password"
          aria-invalid={error === "mismatch"}
          aria-describedby={error ? ids.error : undefined}
          className={authInputClass}
        />
      </label>
      {error && (
        <p id={ids.error} role="alert" className="text-sm text-destructive">
          {message(error)}
        </p>
      )}
      <Button type="submit" size="touch" className="w-full" disabled={pending || token === undefined}>
        {t("submit")}
      </Button>
    </form>
  );
}
