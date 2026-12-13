"use client";

import { useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { useDemoRole } from "@/components/shell/demo-role";
import { isRole, homeFor, requiresTwoFactor, roles } from "@/lib/permissions";
import { authInputClass } from "./auth-frame";

/**
 * Login (S-29), static in Phase A. Safety by construction: the inputs have no
 * `name`, so even a native submit before hydration sends nothing; the password
 * is read only to check that it is not empty and is cleared right after; no
 * request is made. Every role then enters the 2FA code; the demo role picks
 * where the prototype lands after it.
 */
export function LoginForm() {
  const t = useTranslations("auth.login");
  const tRoles = useTranslations("shell.roles");
  const router = useRouter();
  const [role, setRole] = useDemoRole();
  const [email, setEmail] = useState("");
  const [error, setError] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  const ids = { email: useId(), password: useId(), role: useId(), error: useId() };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const hasPassword = (password.current?.value.length ?? 0) > 0;
    if (password.current) password.current.value = "";
    if (!email.includes("@") || !hasPassword) {
      setError(true);
      return;
    }
    router.push(requiresTwoFactor(role) ? "/login/2fa" : homeFor(role));
  };

  return (
    <form
      method="post"
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-4"
      aria-describedby={error ? ids.error : undefined}
    >
      <label htmlFor={ids.email} className="flex flex-col gap-1.5 text-sm font-semibold">
        {t("email")}
        <input
          id={ids.email}
          type="email"
          autoComplete="username"
          inputMode="email"
          placeholder={t("emailPlaceholder")}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={error && !email.includes("@")}
          className={authInputClass}
        />
      </label>
      <label htmlFor={ids.password} className="flex flex-col gap-1.5 text-sm font-semibold">
        {t("password")}
        <input
          id={ids.password}
          ref={password}
          type="password"
          autoComplete="current-password"
          className={authInputClass}
        />
      </label>
      {error && (
        <p id={ids.error} role="alert" className="text-sm text-destructive">
          {t("missing")}
        </p>
      )}
      <label htmlFor={ids.role} className="flex flex-col gap-1.5 text-sm font-semibold">
        {t("demoRole")}
        <select
          id={ids.role}
          value={role}
          onChange={(e) => isRole(e.target.value) && setRole(e.target.value)}
          className={authInputClass}
        >
          {roles.map((r) => (
            <option key={r} value={r}>
              {tRoles(r)}
            </option>
          ))}
        </select>
      </label>
      <Button type="submit" size="touch" className="w-full">
        {t("submit")}
      </Button>
      <Link
        href="/reset"
        className="self-center text-sm font-semibold text-ink underline-offset-4 hover:underline"
      >
        {t("forgot")}
      </Link>
    </form>
  );
}
