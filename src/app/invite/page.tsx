import { Suspense } from "react";
import type { Metadata } from "next";
import { WithAuthMode } from "@/features/auth/auth-mode";
import { InvitationScreen } from "@/features/auth/auth-pages";

// The link's token is in the address fragment; no-referrer keeps the page's address out of other requests.
export const metadata: Metadata = {
  title: "Casa Prumo",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/** First password from the owner's invitation link (B-12); open without signing in. */
export default function InvitationPage() {
  return (
    <Suspense>
      <WithAuthMode>{(mode) => <InvitationScreen mode={mode} />}</WithAuthMode>
    </Suspense>
  );
}
