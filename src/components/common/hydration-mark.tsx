"use client";

import { useEffect } from "react";

/**
 * Marks `<html data-hydrated>` once React has hydrated the page. Screens render their content in
 * the server HTML (A-37b), so it is visible before buttons and shortcuts work; Playwright waits for
 * this mark after every `goto` (tests/e2e/fixtures.ts) instead of racing hydration.
 */
export function HydrationMark() {
  useEffect(() => {
    document.documentElement.dataset.hydrated = "true";
  }, []);
  return null;
}
