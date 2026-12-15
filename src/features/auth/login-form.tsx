"use client";

import { useId, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { useDemoRole } from "@/components/shell/demo-role";
import { isRole, homeFor, requiresTwoFactor, roles } from "@/lib/permissions";
import type { AuthMode } from "@/server/auth/config";
import { signInAction } from "./actions";
import { authInputClass } from "./auth-frame";

type LoginError = "missing" | "invalid" | "rateLimited" | "failed";

/**
 * Login (S-29). The inputs have no `name`, so a native submit before
 * hydration sends nothing; the password is read once, passed to the server
 * action and cleared. Real mode (B-08, B-09): the server checks it and sets a
 * cookie whose session opens only the code screen; the person's role and
 * landing page come with the code. Demo: no request checks anything and the
 * demo role picks the landing page.
 */
export function LoginForm({ mode }: { mode: AuthMode }) {
  const t = useTranslations("auth.login");
  const tRoles = useTranslations("shell.roles");
  const router = useRouter();
  const [role, setRole] = useDemoRole();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<LoginError | null>(null);
  const [pending, startTransition] = useTransition();
  const password = useRef<HTMLInputElement>(null);
  const ids = { email: useId(), password: useId(), role: useId(), error: useId() };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const typed = password.current?.value ?? "";
    if (password.current) password.current.value = "";
    if (!email.includes("@") || typed.length === 0) {
      setError("missing");
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await signInAction({ email, password: typed });
      // Real sign-in: the code is owed (B-09); the role, and so the landing page, comes after it.
      if (result.status === "second_factor") return router.push("/login/2fa");
      if (result.status !== "demo") {
        setError(
          result.status === "invalid"
            ? "invalid"
            : result.status === "rate_limited"
              ? "rateLimited"
              : "failed",
        );
        return;
      }
      router.push(requiresTwoFactor(role) ? "/login/2fa" : homeFor(role));
    });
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
          aria-invalid={error !== null && error !== "rateLimited" && error !== "failed"}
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
          {t(error)}
        </p>
      )}
      {mode === "demo" && (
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
      )}
      <Button type="submit" size="touch" className="w-full" disabled={pending}>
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
