import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // The quote PDF (B-16) renders on the server with react-pdf, loaded by Node as published.
  serverExternalPackages: ["@react-pdf/renderer"],
  // `npm run dev:lan` passes this PC's Wi-Fi address so a phone may load dev assets.
  allowedDevOrigins: process.env.CP_LAN_HOSTS?.split(",").filter(Boolean) ?? [],
  // The owner's home is Goals (docs/PLANNER_DEV.md 3.3).
  // The service worker (A-35) must never be cached by the browser or a proxy,
  // so a new version reaches phones on the next visit.
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        ],
      },
    ];
  },
  async redirects() {
    return [{ source: "/", destination: "/goals", permanent: false }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

export default withNextIntl(nextConfig);
