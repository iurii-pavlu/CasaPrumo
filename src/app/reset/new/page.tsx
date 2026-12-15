import { Suspense } from "react";
import type { Metadata } from "next";
import { WithAuthMode } from "@/features/auth/auth-mode";
import { NewPasswordScreen } from "@/features/auth/auth-pages";

// The link's token is in the address fragment; no-referrer keeps the page's address out of other requests.
export const metadata: Metadata = {
  title: "Casa Prumo",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/** New password from the e-mailed link (S-29, B-08). */
export default function NewPasswordPage() {
  return (
    <Suspense>
      <WithAuthMode>{(mode) => <NewPasswordScreen mode={mode} />}</WithAuthMode>
    </Suspense>
  );
}
