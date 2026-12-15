import { Suspense } from "react";
import type { Metadata } from "next";
import { WithAuthMode } from "@/features/auth/auth-mode";
import { TwoFactorScreen } from "@/features/auth/auth-pages";

export const metadata: Metadata = { title: "Casa Prumo", robots: { index: false, follow: false } };

/** 2FA code from Google Authenticator for every user (S-29): not checked until B-09. */
export default function TwoFactorPage() {
  return (
    <Suspense>
      <WithAuthMode>{(mode) => <TwoFactorScreen mode={mode} />}</WithAuthMode>
    </Suspense>
  );
}
