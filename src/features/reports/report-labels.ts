/**
 * Words of a report: column headers, names from other sections and the
 * report's own lines. One resolver for the preview, the print page and the
 * CSV the server builds (B-06c), so the file says what the screen showed.
 */
import { financePeriods } from "@/demo/finance";
import type { Person } from "@/demo/types";
import { shortRange } from "@/features/finance/logic";
import type { Locale } from "@/i18n/config";
import { formatDate } from "@/lib/dates";
import type { Report, ReportCsvLabels, TextRef } from "./builder-logic";

/** A translator over the whole message tree: `t("reports.builder.types.pnl")`. */
export type FullTranslate = (key: string, values?: Record<string, string | number>) => string;

export type ReportLabels = ReportCsvLabels & {
  type: (type: Report["spec"]["type"]) => string;
  period: (spec: Report["spec"]) => string;
  city: (city: Report["spec"]["city"]) => string;
};

export function reportLabels(t: FullTranslate, locale: Locale, people: readonly Person[]): ReportLabels {
  const text = (ref: TextRef): string => {
    switch (ref.ns) {
      case "line":
        return t(`reports.builder.lines.${ref.key}`, { count: ref.count ?? 0 });
      case "category":
        return t(`finance.categories.${ref.key}`);
      case "channel":
        return t(`marketing.channels.${ref.key}`);
      case "city":
        return t(`cities.${ref.key}`);
      case "person":
        return people.find((p) => p.id === ref.key)?.displayName[locale] ?? ref.key;
      case "status":
        return t(`marketing.campaignStatus.${ref.key}`);
      case "localized":
        return ref.value[locale];
      case "raw":
        return ref.value;
    }
  };

  return {
    column: (id) => t(`reports.builder.columns.${id}`),
    text,
    date: formatDate,
    type: (type) => t(`reports.builder.types.${type}`),
    period: (spec) =>
      t(`reports.builder.periods.${spec.period}`, { range: shortRange(financePeriods[spec.period]) }),
    city: (city) => t(`cities.${city}`),
  };
}
