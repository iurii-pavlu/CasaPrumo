import { Suspense } from "react";
import type { Metadata } from "next";
import { WithAuthMode } from "@/features/auth/auth-mode";
import { ResetScreen } from "@/features/auth/auth-pages";

export const metadata: Metadata = { title: "Casa Prumo", robots: { index: false, follow: false } };

/** Password reset request (S-29): sends the link in real mode (B-08). */
export default function ResetPage() {
  return (
    <Suspense>
      <WithAuthMode>{(mode) => <ResetScreen mode={mode} />}</WithAuthMode>
    </Suspense>
  );
}
