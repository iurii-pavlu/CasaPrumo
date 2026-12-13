import type { Metadata } from "next";
import { ResetScreen } from "@/features/auth/auth-pages";

export const metadata: Metadata = { title: "Casa Prumo", robots: { index: false, follow: false } };

/** Password reset request (S-29, A-35): static in Phase A. */
export default function ResetPage() {
  return <ResetScreen />;
}
