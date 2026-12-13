import type { Metadata } from "next";
import { OfflineScreen } from "@/features/pwa/offline-screen";

export const metadata: Metadata = { title: "Casa Prumo", robots: { index: false, follow: false } };

/**
 * PWA offline page (S-30, A-35). The service worker keeps this page and serves
 * it for any page that cannot load without network. It shows no data.
 */
export default function OfflinePage() {
  return <OfflineScreen />;
}
