import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { Suspense } from "react";
import { HydrationMark } from "@/components/common/hydration-mark";
import { I18nProvider } from "@/components/common/i18n-provider";
import { Toaster } from "@/components/ui/sonner";
import { ServiceWorkerRegister } from "@/features/pwa/service-worker-register";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin", "cyrillic"],
});

export const metadata: Metadata = {
  title: "Casa Prumo",
  description: "Casa Prumo",
  appleWebApp: { capable: true, title: "Casa Prumo", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  themeColor: "#24302C",
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ru" className={`${inter.variable} h-full antialiased`}>
      <body className="min-h-full font-sans">
        {/* The language comes from a cookie, so everything below renders per request. */}
        <Suspense fallback={null}>
          <I18nProvider>
            {children}
            <ServiceWorkerRegister />
            <HydrationMark />
          </I18nProvider>
        </Suspense>
        <Toaster position="bottom-center" duration={3000} />
      </body>
    </html>
  );
}
