import type { Locale } from "@/i18n/config";

const TIME_ZONE = "America/Sao_Paulo";

/** Weekday and dd/MM of an ISO date ("2026-12-07"), e.g. RU "Пн" + "07/12", PT "seg" + "07/12". */
export function formatDayParts(isoDate: string, locale: Locale): { weekday: string; date: string } {
  const [y, m, d] = isoDate.split("-").map(Number);
  const noonUtc = new Date(Date.UTC(y, m - 1, d, 15));
  let weekday = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: TIME_ZONE })
    .format(noonUtc)
    .replace(/\.$/, "");
  if (locale === "ru") weekday = weekday.charAt(0).toUpperCase() + weekday.slice(1);
  const date = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
  return { weekday, date };
}

/** HH:mm in São Paulo time. */
export function formatClock(instant: Date | string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: TIME_ZONE,
  }).format(typeof instant === "string" ? new Date(instant) : instant);
}

/** DD/MM/YYYY of an ISO date ("2026-12-07" → "07/12/2026"), the format used in Brazil and Russia. */
export function formatDate(isoDate: string): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

/** `count` calendar days as ISO dates, starting with the given one. */
export function isoDays(from: string, count: number): string[] {
  const [y, m, d] = from.slice(0, 10).split("-").map(Number);
  return Array.from({ length: count }, (_, i) =>
    new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10),
  );
}

/** DD/MM of an ISO date ("2026-12-07" → "07/12"). */
export const formatDayMonth = (isoDate: string): string => formatDate(isoDate).slice(0, 5);

/** The São Paulo calendar day of an instant, as an ISO date ("2026-12-22"). */
export function localDateOf(instant: Date | string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(
    typeof instant === "string" ? new Date(instant) : instant,
  );
}
