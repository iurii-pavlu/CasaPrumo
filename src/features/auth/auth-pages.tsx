"use client";

import { useTranslations } from "next-intl";
import type { AuthMode } from "@/server/auth/config";
import { AuthFrame } from "./auth-frame";
import { LoginForm } from "./login-form";
import { NewPasswordForm } from "./new-password-form";
import { ResetForm } from "./reset-form";
import { TwoFactorForm } from "./two-factor-form";

/**
 * S-29 screens, each a frame with its form. `mode` comes from the server
 * (B-08): "demo" keeps the clickable prototype and its note, "real" checks
 * the password.
 */
export function LoginScreen({ mode }: { mode: AuthMode }) {
  const t = useTranslations("auth");
  return (
    <AuthFrame title={t("login.title")} note={mode === "demo" ? t("demoNote") : null}>
      <LoginForm mode={mode} />
    </AuthFrame>
  );
}

export function TwoFactorScreen({ mode }: { mode: AuthMode }) {
  const t = useTranslations("auth");
  return (
    <AuthFrame title={t("twoFactor.title")} note={mode === "demo" ? t("demoNote") : null}>
      <TwoFactorForm mode={mode} />
    </AuthFrame>
  );
}

export function ResetScreen({ mode }: { mode: AuthMode }) {
  const t = useTranslations("auth");
  return (
    <AuthFrame title={t("reset.title")} note={mode === "demo" ? t("demoNote") : null}>
      <ResetForm />
    </AuthFrame>
  );
}

export function NewPasswordScreen({ mode }: { mode: AuthMode }) {
  const t = useTranslations("auth");
  return (
    <AuthFrame title={t("newPassword.title")} note={mode === "demo" ? t("demoNote") : null}>
      <NewPasswordForm />
    </AuthFrame>
  );
}

/** First password from the owner's invitation link (B-12). */
export function InvitationScreen({ mode }: { mode: AuthMode }) {
  const t = useTranslations("auth");
  return (
    <AuthFrame title={t("invite.title")} note={mode === "demo" ? t("demoNote") : null}>
      <NewPasswordForm purpose="invite" />
    </AuthFrame>
  );
}
