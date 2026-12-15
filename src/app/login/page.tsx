import { Suspense } from "react";
import type { Metadata } from "next";
import { WithAuthMode } from "@/features/auth/auth-mode";
import { LoginScreen } from "@/features/auth/auth-pages";

export const metadata: Metadata = { title: "Casa Prumo", robots: { index: false, follow: false } };

/** Login (S-29): the demo, or the real password check when the server has the database (B-08). */
export default function LoginPage() {
  return (
    <Suspense>
      <WithAuthMode>{(mode) => <LoginScreen mode={mode} />}</WithAuthMode>
    </Suspense>
  );
}
