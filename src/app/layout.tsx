import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { Suspense } from "react";
import { I18nProvider } from "@/components/common/i18n-provider";
import { Toaster } from "@/components/ui/sonner";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin", "cyrillic"],
});

export const metadata: Metadata = {
  title: "Casa Prumo",
  description: "Casa Prumo",
};

export const viewport: Viewport = {
  themeColor: "#26313B",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ru" className={`${inter.variable} h-full antialiased`}>
      <body className="min-h-full font-sans">
        {/* The language comes from a cookie, so everything below renders per request. */}
        <Suspense fallback={null}>
          <I18nProvider>{children}</I18nProvider>
        </Suspense>
        <Toaster position="bottom-center" duration={3000} />
      </body>
    </html>
  );
}
