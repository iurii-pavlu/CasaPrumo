/**
 * Contractor panel (S-25, docs/PLANNER_DEV.md §4): how one contractor's
 * campaigns turned into leads, quotes, orders and revenue, their tasks and
 * their report. The only way the screen reads these figures: every call
 * checks `canSeeContractorPanel` and keeps only the rows of that contractor
 * (docs/BACKEND.md §7 row-level access), so a screen that forgets to hide
 * something still gets nothing it may not show. Phase B repeats the same
 * filter in the repository layer and in Postgres RLS.
 *
 * Nothing here carries a client's name or phone, and no company figure
 * (cash, P&L, other channels): only the contractor's own campaigns.
 */
import { people } from "@/demo/company";
import { weekTasks, type WeekTask } from "@/demo/goals-week";
import { campaigns as demoCampaigns, marketingPeriod, type Campaign, type ChannelId } from "@/demo/marketing";
import type { SocialNetworkId, SocialPost } from "@/demo/social";
import type { CityId, ContractorWork, LocalizedText } from "@/demo/types";
import { cac, roas, type CityFilter } from "@/features/marketing/logic";
import { csvMoney, toCsv } from "@/lib/csv";
import { canSeeContractorPanel } from "@/lib/permissions";
import type { Viewer } from "@/lib/viewer";

export { demoViewer, type Viewer } from "@/lib/viewer";

/** Contractors whose panel the viewer may open: their own, or every contractor for the owner. */
export function panelContractorIds(viewer: Viewer): string[] {
  return people
    .filter((p) => p.role === "contractor")
    .map((p) => p.id)
    .filter((id) => canSeeContractorPanel(viewer.role, viewer.personId, id));
}

/** One campaign as the panel shows it. Fields are copied one by one, so a new campaign field never leaks. */
export interface PanelCampaign {
  code: string;
  name: string;
  channel: ChannelId;
  cityId: CityId;
  status: Campaign["status"];
  spendCents: number;
  leads: number;
  quotes: number;
  orders: number;
  revenueCents: number;
  /** spend ÷ leads; null without leads. */
  costPerLeadCents: number | null;
  /** spend ÷ orders; null without orders. */
  cacCents: number | null;
  /** revenue ÷ spend, one decimal; null without spend. */
  roas: number | null;
}

export interface PanelKpis {
  spendCents: number;
  leads: number;
  quotes: number;
  orders: number;
  revenueCents: number;
  cacCents: number | null;
  roas: number | null;
}

export interface ContractorPanel {
  contractorId: string;
  /** The week the campaign figures cover (the Marketing week). */
  period: { from: string; to: string };
  kpis: PanelKpis;
  campaigns: PanelCampaign[];
  /** The contractor's tasks of the planning week (ticked off in Goals). */
  tasks: WeekTask[];
}

interface Sources {
  campaigns: readonly Campaign[];
  tasks: readonly WeekTask[];
}

const demoSources: Sources = { campaigns: demoCampaigns, tasks: weekTasks };

function toPanelCampaign(c: Campaign): PanelCampaign {
  return {
    code: c.code,
    name: c.name,
    channel: c.channel,
    cityId: c.cityId,
    status: c.status,
    spendCents: c.spendCents,
    leads: c.leads,
    quotes: c.quotes,
    orders: c.orders,
    revenueCents: c.revenueCents,
    costPerLeadCents: c.leads > 0 ? Math.round(c.spendCents / c.leads) : null,
    cacCents: cac(c.spendCents, c.orders),
    roas: roas(c.revenueCents, c.spendCents),
  };
}

export function panelKpis(rows: readonly PanelCampaign[]): PanelKpis {
  const sum = (pick: (c: PanelCampaign) => number) => rows.reduce((n, c) => n + pick(c), 0);
  const spendCents = sum((c) => c.spendCents);
  const orders = sum((c) => c.orders);
  const revenueCents = sum((c) => c.revenueCents);
  return {
    spendCents,
    leads: sum((c) => c.leads),
    quotes: sum((c) => c.quotes),
    orders,
    revenueCents,
    cacCents: cac(spendCents, orders),
    roas: roas(revenueCents, spendCents),
  };
}

/**
 * The panel of one contractor for the viewer, or null when the viewer may not
 * open it (another contractor's panel, or a role without the panel).
 */
export function contractorPanelFor(
  viewer: Viewer,
  contractorId: string,
  city: CityFilter,
  sources: Sources = demoSources,
): ContractorPanel | null {
  if (!canSeeContractorPanel(viewer.role, viewer.personId, contractorId)) return null;
  const rows = sources.campaigns
    .filter((c) => c.contractorId === contractorId && (city === "all" || c.cityId === city))
    .map(toPanelCampaign);
  return {
    contractorId,
    period: { ...marketingPeriod },
    kpis: panelKpis(rows),
    campaigns: rows,
    tasks: sources.tasks.filter((t) => t.assigneeId === contractorId),
  };
}

/** What a contractor does (ads, content): which parts of the panel apply. */
export function contractorWork(contractorId: string): readonly ContractorWork[] {
  return people.find((p) => p.id === contractorId && p.role === "contractor")?.work ?? [];
}

/** One of the content contractor's posts as the panel lists it. */
export interface PanelPost {
  id: string;
  network: SocialNetworkId;
  status: SocialPost["status"];
  at: string;
  title: LocalizedText;
}

/** The content contractor's posts (A-34b): counts, views of the published ones, what comes next. */
export interface PanelPosts {
  published: number;
  scheduled: number;
  drafts: number;
  /** Views and reach of the published posts; reach is null where no network counts it (YouTube). */
  views: number;
  reach: number | null;
  /** Scheduled posts and drafts from `today` on, in time order. */
  upcoming: PanelPost[];
}

/**
 * The posts one content contractor made, for the viewer, or null when the
 * viewer may not open that panel. Only posts whose `authorId` is that
 * contractor; fields copied one by one, no media (they name the client).
 */
export function contractorPostsFor(
  viewer: Viewer,
  contractorId: string,
  posts: readonly SocialPost[],
  today: string,
): PanelPosts | null {
  if (!canSeeContractorPanel(viewer.role, viewer.personId, contractorId)) return null;
  const own = posts.filter((p) => p.authorId !== undefined && p.authorId === contractorId);
  const published = own.filter((p) => p.status === "published" && p.stats);
  return {
    published: published.length,
    scheduled: own.filter((p) => p.status === "scheduled").length,
    drafts: own.filter((p) => p.status === "draft").length,
    views: published.reduce((n, p) => n + (p.stats?.views ?? 0), 0),
    reach: published.some((p) => p.stats?.reach != null)
      ? published.reduce((n, p) => n + (p.stats?.reach ?? 0), 0)
      : null,
    upcoming: own
      .filter((p) => p.status !== "published" && p.at.slice(0, 10) >= today)
      .sort((a, b) => a.at.localeCompare(b.at))
      .map((p) => ({ id: p.id, network: p.network, status: p.status, at: p.at, title: p.title })),
  };
}

export interface PanelCsvLabels {
  column: (id: PanelCsvColumn) => string;
  channel: (id: ChannelId) => string;
  city: (id: CityId) => string;
  status: (status: Campaign["status"]) => string;
  total: string;
}

export const panelCsvColumns = [
  "code",
  "campaign",
  "channel",
  "city",
  "status",
  "spend",
  "leads",
  "quotes",
  "orders",
  "revenue",
] as const;
export type PanelCsvColumn = (typeof panelCsvColumns)[number];

/**
 * «Скачать отчёт»: the contractor's campaigns as CSV through the shared writer
 * (src/lib/csv.ts), then a totals line. Only what the panel shows.
 */
export function contractorReportCsv(panel: ContractorPanel, labels: PanelCsvLabels): string {
  const count = (n: number) => String(n);
  return toCsv([
    panelCsvColumns.map((c) => labels.column(c)),
    ...panel.campaigns.map((c) => [
      c.code,
      c.name,
      labels.channel(c.channel),
      labels.city(c.cityId),
      labels.status(c.status),
      csvMoney(c.spendCents),
      count(c.leads),
      count(c.quotes),
      count(c.orders),
      csvMoney(c.revenueCents),
    ]),
    [
      labels.total,
      "",
      "",
      "",
      "",
      csvMoney(panel.kpis.spendCents),
      count(panel.kpis.leads),
      count(panel.kpis.quotes),
      count(panel.kpis.orders),
      csvMoney(panel.kpis.revenueCents),
    ],
  ]);
}

/** e.g. casa-prumo-contractor-contractor-ads-2026-11-30-2026-12-06-all.csv */
export function contractorReportFileName(panel: ContractorPanel, city: CityFilter): string {
  return `casa-prumo-contractor-${panel.contractorId}-${panel.period.from}-${panel.period.to}-${city}.csv`;
}
