"use client";

import { useEffect } from "react";

/** Keeps <html lang> in step with the active locale (the root layout is static). */
export function HtmlLang({ locale }: { locale: string }) {
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return null;
}
