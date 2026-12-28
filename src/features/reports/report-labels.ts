/**
 * Words of a report: column headers, names from other sections and the
 * report's own lines. One resolver for the preview, the print page and the
 * CSV the server builds (B-06c), so the file says what the screen showed.
 */
import type { Locale } from "@/i18n/config";
import { formatDate } from "@/lib/dates";
import type { ReportCsvLabels, ReportSpec, ReportType, TextRef } from "./builder-logic";
import { rangeLabel, type ReportCalendar, type ReportPeriodId } from "./period";

/** A translator over the whole message tree: `t("reports.builder.types.pnl")`. */
export type FullTranslate = (key: string, values?: Record<string, string | number>) => string;

export type ReportLabels = ReportCsvLabels & {
  type: (type: ReportType) => string;
  period: (period: ReportPeriodId, calendar: ReportCalendar) => string;
  city: (city: ReportSpec["city"]) => string;
};

export function reportLabels(t: FullTranslate, locale: Locale): ReportLabels {
  const text = (ref: TextRef): string => {
    switch (ref.ns) {
      case "line":
        return t(`reports.builder.lines.${ref.key}`, { count: ref.count ?? 0 });
      case "payNoCity":
        return t("reports.builder.lines.payNoCity", { name: ref.person[locale] });
      case "category":
        return t(`finance.categories.${ref.key}`);
      case "channel":
        return t(`marketing.channels.${ref.key}`);
      case "adChannel":
        return t(`metrics.channelsLong.${ref.key}`);
      case "campaignChannel":
        return t(`marketing.campaigns.channels.${ref.key}`);
      case "city":
        return t(`cities.${ref.key}`);
      case "status":
        return ref.key === "closed"
          ? t("marketing.campaigns.statusClosed")
          : t(`marketing.campaignStatus.${ref.key}`);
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
    period: (period, calendar) =>
      period === "custom"
        ? t("reports.builder.periods.custom")
        : t(`reports.builder.periods.${period}`, {
            range: rangeLabel(calendar.periods[period], calendar.today),
          }),
    city: (city) => t(`cities.${city}`),
  };
}
