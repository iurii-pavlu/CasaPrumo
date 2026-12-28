/**
 * «Скачать отчёт» of the contractor panel (S-25, C-15): the campaigns the panel
 * shows under a city tab and their totals as CSV, built on the server from the
 * contractor repository, so the file holds only what its reader may see, and
 * journalled by the export service.
 */
import { createTranslator } from "next-intl";
import type { CityFilter } from "@/components/shell/city-filter";
import { cities } from "@/demo/company";
import { parsePanelPeriod, type ContractorPanelData, type PanelQuery } from "@/features/contractor/data";
import { contractorReportCsv, panelInCity } from "@/features/contractor/panel";
import { panelCsvLabels, type PanelTranslate } from "@/features/contractor/panel-labels";
import type { Locale } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import type { ExportFile } from "@/server/audit/export";

export interface PanelReportQuery extends PanelQuery {
  contractorId: string;
  city: CityFilter;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The query of `/api/exports/contractor-report`, or null when a value is not a known one. The contractor is always named. */
export function parsePanelReportQuery(params: URLSearchParams): PanelReportQuery | null {
  const contractorId = params.get("c") ?? "";
  const period = parsePanelPeriod(params.get("period"));
  const city = params.get("city") ?? "all";
  if (!UUID.test(contractorId) || !period) return null;
  if (city !== "all" && !cities.some((c) => c.id === city)) return null;
  return { contractorId: contractorId.toLowerCase(), period, city: city as CityFilter };
}

/** The report in `locale`; null in the demo and for a contractor who runs no ads. */
export function contractorReportFile(
  data: ContractorPanelData | null,
  city: CityFilter,
  locale: Locale,
): ExportFile<string> | null {
  if (!data?.shown?.work.includes("ads")) return null;
  const panel = panelInCity(data.shown.panel, city);
  const t = createTranslator({ locale, messages: messages[locale] }) as unknown as PanelTranslate;
  return { content: contractorReportCsv(panel, panelCsvLabels(t)), rowCount: panel.campaigns.length };
}
