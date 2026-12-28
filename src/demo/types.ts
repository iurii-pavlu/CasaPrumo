/**
 * Demo data model for the Phase A prototype. Names follow docs/BACKEND.md §2
 * (tables `users`, `cities`, `clients`, `orders`, `jobs`, `okr_*`) so the seed
 * can become the Phase B seed script. Money is always integer cents.
 * All people, phones and addresses are invented (LGPD).
 */
import type { Locale } from "@/i18n/config";

/** Text that the owner types in the app; stored per language for the demo. */
export type LocalizedText = Record<Locale, string>;

export type CityId = "blumenau" | "balneario-camboriu" | "itajai" | "itapema" | "florianopolis";

export interface City {
  id: CityId;
  /** Short code on order cards: [BLU], [BC]. */
  code: string;
  status: "active" | "locked";
  /** i18n key under `cities.launchCondition` for locked cities. */
  launchConditionKey?: "okrAndProfit" | "later";
}

export type Role = "owner" | "manager" | "installer" | "contractor" | "accountant";

/** What a contractor does for the company: ads (campaigns) or content (social posts). */
export type ContractorWork = "ads" | "content";

export interface Person {
  id: string;
  role: Role;
  displayName: LocalizedText;
  /** Contractors only: which of their panel's parts and pages apply (docs/03_screens.md S-25). */
  work?: readonly ContractorWork[];
}

export interface CompanySnapshot {
  /** Anchor clock for every screen: Mon 07/12/2026 17:42 in São Paulo. */
  now: string;
  /** Anchor date, ISO. */
  today: string;
  cashCents: number;
  cashChangeTodayCents: number;
  sprint: { number: number; startDate: string; day: number; length: number };
}

/** `clients.access_status`: building access for the installer. */
export type AccessStatus = "cleared" | "pending" | "house";

export type Channel = "B2C" | "B2B";

export interface Client {
  id: string;
  firstName: string;
  cityId: CityId;
  district?: string;
  channel: Channel;
  /** Masked demo phone, never a real number. */
  phoneMasked: string;
  /** With the database: the version named back when the client's phone changes (C-29). */
  version?: string;
  /** `clients.marketing_consent`; absent means no consent (LGPD default). */
  marketingConsent?: boolean;
}

/** Pipeline columns of S-04 (docs/mockups/Market.dc.html), in order. */
export const orderStatuses = [
  "new_lead",
  "quote_sent",
  "visit_scheduled",
  "job_scheduled",
  "paid",
  "lost",
] as const;
export type OrderStatus = (typeof orderStatuses)[number];

export interface Order {
  number: string;
  clientId: string;
  cityId: CityId;
  status: OrderStatus;
  /** Short job description as typed by the owner. */
  title: LocalizedText;
  /** Quote or final amount; null while no quote exists. */
  amountCents: number | null;
  /** Lead source as shown on the card. */
  source: LocalizedText;
  /** ISO date the order was paid (status `paid`). */
  paidAt?: string;
}

export interface KeyResult {
  id: string;
  label: LocalizedText;
  current: number;
  target: number;
  /** How to show the numbers. */
  unit: "count" | "percent" | "moneyCents" | "boolean";
  /** With the database: the value is counted from the data (orders, reviews…), not typed at a check-in (B-28). */
  bound?: boolean;
  /** With the database: confidence 1–10 at the last check-in. */
  confidence?: number;
}

export interface Objective {
  id: string;
  /** Small-caps area label, e.g. "Цель 1 · Заказы". */
  area: LocalizedText;
  title: LocalizedText;
  /** OKR score 0–1 as set at the last check-in. */
  score: number;
  keyResults: KeyResult[];
}

export interface FinanceWeek {
  from: string;
  to: string;
  revenueCents: number;
  costsCents: number;
}

/** 7-day funnel (Metrics, BACKEND.md §20). */
export interface Funnel {
  dialogs: number;
  leads: number;
  quotes: number;
  agreed: number;
  paid: number;
  reviews: number;
}

export type ChecklistItemId = "vacuum" | "floorProtection" | "photos";

export interface InstallerJob {
  id: string;
  orderNumber: string;
  /** Local time HH:mm. */
  scheduledTime: string;
  clientFirstName: string;
  /** Condo / building and unit, as the installer reads it. */
  place: string;
  district: string;
  cityId: CityId;
  accessStatus: AccessStatus;
  /** Short line for the "later today" list. */
  summary: string;
  details: { service: string; surface: string; anchors: string };
  checklist: ChecklistItemId[];
  /** `orders.final_amount_cents`: the Pix charge amount. */
  amountCents: number;
}

export interface InstallerProfile {
  personId: string;
  grade: "junior" | "pleno" | "senior";
  monthlyTarget: { done: number; target: number };
  /** Assistant questions per day. */
  assistantQuota: { used: number; limit: number };
  payout: { accruedCents: number; nextPayoutDate: string };
  skills: { id: InstallerSkillId; confirmed: boolean }[];
  month: InstallerMonthStats;
}

/** One job on the installer's 7-day agenda (S-28). */
export interface InstallerAgendaJob {
  id: string;
  /** ISO date "2026-12-08". */
  date: string;
  /** Local time HH:mm. */
  time: string;
  district: string;
  cityId: CityId;
  accessStatus: AccessStatus;
  summary: string;
}

/** Material or tool issued to the installer (S-28 Estoque). */
export interface InstallerStockItem {
  id: string;
  kind: "material" | "tool";
  name: LocalizedText;
  unit: LocalizedText;
  qty: number;
  /** Flag as low at or below this quantity; tools have none. */
  lowAt?: number;
}

export type InstallerSkillId = "curtains" | "blinds" | "tvMount" | "shelves" | "drywall";

/** The installer's own month (S-28 Perfil). No company figures. */
export interface InstallerMonthStats {
  minutesWorked: number;
  fiveStarReviews: number;
  onTimeJobs: number;
}
