/** Words of the panel's report, the same for the file the server builds and the demo's own (S-25). */
import type { PanelCsvLabels } from "./panel";

/** A translator over the whole message tree: `t("contractorPanel.csv.code")`. */
export type PanelTranslate = (key: string) => string;

export function panelCsvLabels(t: PanelTranslate): PanelCsvLabels {
  return {
    column: (id) => t(`contractorPanel.csv.${id}`),
    channel: (id) => t(`marketing.campaigns.channels.${id}`),
    city: (id) => t(id === null ? "marketing.campaigns.everyCity" : `cities.${id}`),
    status: (status) =>
      t(status === "closed" ? "marketing.campaigns.statusClosed" : `marketing.campaignStatus.${status}`),
    total: t("contractorPanel.table.total"),
  };
}
