"use client";

import { useTranslations } from "next-intl";
import { AuthFrame } from "./auth-frame";
import { LoginForm } from "./login-form";
import { ResetForm } from "./reset-form";
import { TwoFactorForm } from "./two-factor-form";

/** S-29 screens, each a frame with its form. */
export function LoginScreen() {
  const t = useTranslations("auth.login");
  return (
    <AuthFrame title={t("title")}>
      <LoginForm />
    </AuthFrame>
  );
}

export function TwoFactorScreen() {
  const t = useTranslations("auth.twoFactor");
  return (
    <AuthFrame title={t("title")}>
      <TwoFactorForm />
    </AuthFrame>
  );
}

export function ResetScreen() {
  const t = useTranslations("auth.reset");
  return (
    <AuthFrame title={t("title")}>
      <ResetForm />
    </AuthFrame>
  );
}
