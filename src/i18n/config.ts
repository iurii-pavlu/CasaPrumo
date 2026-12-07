export const locales = ["ru", "pt-BR"] as const;
export type Locale = (typeof locales)[number];

/**
 * Cookie that stores the language picked with the RU/PT switch. The choice
 * is remembered per device and applies to every screen, the installer app
 * included (owner decision 2026-12-07: the installer also works in RU).
 */
export const LOCALE_COOKIE = "NEXT_LOCALE";

export const defaultLocale: Locale = "ru";

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (locales as readonly string[]).includes(value);
}

/** The remembered choice, or Russian when nothing was picked yet. */
export function resolveLocale(cookieValue?: string | null): Locale {
  return isLocale(cookieValue) ? cookieValue : defaultLocale;
}
