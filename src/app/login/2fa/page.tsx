import type { Metadata } from "next";
import { TwoFactorScreen } from "@/features/auth/auth-pages";

export const metadata: Metadata = { title: "Casa Prumo", robots: { index: false, follow: false } };

/** 2FA code for the owner and the manager (S-29, A-35): static in Phase A. */
export default function TwoFactorPage() {
  return <TwoFactorScreen />;
}
