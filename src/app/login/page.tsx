import type { Metadata } from "next";
import { LoginScreen } from "@/features/auth/auth-pages";

export const metadata: Metadata = { title: "Casa Prumo", robots: { index: false, follow: false } };

/** Login (S-29, A-35): static in Phase A, real auth in Phase B (B-08). */
export default function LoginPage() {
  return <LoginScreen />;
}
