/**
 * Developer pages (/dev/*) exist in `next dev`, and in production builds only
 * when CP_DEV_PAGES=1 (set by the Playwright web server). Never on the VPS.
 */
export function devPagesEnabled(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.CP_DEV_PAGES === "1";
}
