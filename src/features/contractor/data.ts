/**
 * What the contractor panel reads with the database (S-25, C-15), loaded on
 * the server by `src/server/marketing/contractor-panel.ts`. In the demo it is
 * null and the screen reads the demo set through `contractorPanelFor`.
 */
import type { CampaignChannel } from "@/features/marketing/campaign-logic";
import type { ContractorWork, LocalizedText } from "@/demo/types";
import type { ContractorPanel } from "./panel";

/** The periods of the panel: the last days up to today, as Metrics counts them (São Paulo). */
export const panelPeriods = ["7", "30"] as const;
export type PanelPeriod = (typeof panelPeriods)[number];

export interface PanelQuery {
  /** Whose panel: the owner's pick (the first contractor when none); a contractor has only their own. */
  contractorId: string | null;
  period: PanelPeriod;
}

/** `?period=`, or null when it is not one of the panel's. None means 7 days. */
export function parsePanelPeriod(value: string | null | undefined): PanelPeriod | null {
  return value ? (panelPeriods.find((p) => p === value) ?? null) : "7";
}

const DAY_MS = 86_400_000;

/** The period's São Paulo days up to `today`, both included. */
export function panelRange(period: PanelPeriod, today: string): { from: string; to: string } {
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - (Number(period) - 1) * DAY_MS);
  return { from: from.toISOString().slice(0, 10), to: today };
}

/** Up to which day the spend of a channel's campaigns is entered. */
export interface SpendThrough {
  channel: CampaignChannel;
  date: string;
}

export interface ContractorPanelData {
  /** Whose panel can be opened: every contractor for the owner, only oneself for a contractor. */
  choices: { id: string; name: LocalizedText }[];
  period: PanelPeriod;
  /** Null for an owner who has no contractors, or who named someone who is none. */
  shown: {
    panel: ContractorPanel;
    /** What the contractor does: campaigns and the report belong to `ads`. */
    work: readonly ContractorWork[];
    /** Short names of the key results of the tasks, by id. */
    krLabels: Record<string, LocalizedText>;
    spendThrough: SpendThrough[];
  } | null;
}

/** e.g. casa-prumo-contractor-2026-12-21-2026-12-27-all.csv */
export function panelReportFileName(range: { from: string; to: string }, city: string): string {
  return `casa-prumo-contractor-${range.from}-${range.to}-${city}.csv`;
}
