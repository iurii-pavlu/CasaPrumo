/**
 * Demo seed for Settings → «ИИ и уведомления» (S-24, mockup Settings, A-26).
 * Shapes follow docs/BACKEND.md §2 and §16 (`ai_connections`, `ai_routes`,
 * `telegram_bot`, `telegram_recipients`, `notification_rules`).
 *
 * Secrets are write-only (BACKEND §16.1): the seed holds only the last four
 * characters that the screen shows as `••••last4`, never a key or token.
 * The four characters are invented.
 */
import { sumCents } from "@/lib/money";
import { aiUsageDays } from "./ai-usage";

export type ConnectionType = "openai_chat" | "openai_responses" | "anthropic_messages";

export const connectionTypes: readonly ConnectionType[] = [
  "anthropic_messages",
  "openai_chat",
  "openai_responses",
];

export type ConnectionStatus =
  | { kind: "ok"; latencyMs: number; testedAt: string }
  | { kind: "error"; testedAt: string }
  | { kind: "untested" };

export interface AiConnection {
  id: string;
  name: string;
  type: ConnectionType;
  baseUrl: string;
  model: string;
  /** Last four characters of the stored key; null when no key is saved. */
  keyLast4: string | null;
  dailyCapCents: number;
  status: ConnectionStatus;
}

export const aiConnections: readonly AiConnection[] = [
  {
    id: "deepseek-flash",
    name: "DeepSeek Flash",
    type: "openai_chat",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-v4-flash",
    keyLast4: "a91f",
    dailyCapCents: 200,
    status: { kind: "ok", latencyMs: 420, testedAt: "2026-12-07T17:40:00-03:00" },
  },
  {
    id: "deepseek-pro",
    name: "DeepSeek Pro",
    type: "openai_chat",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-v4-pro",
    keyLast4: "a91f",
    dailyCapCents: 300,
    status: { kind: "ok", latencyMs: 610, testedAt: "2026-12-07T17:40:00-03:00" },
  },
  {
    id: "claude-reports",
    name: "Claude (отчёты)",
    type: "anthropic_messages",
    baseUrl: "https://api.anthropic.com",
    model: "claude-sonnet-5-5",
    keyLast4: "7c2e",
    dailyCapCents: 600,
    status: { kind: "ok", latencyMs: 880, testedAt: "2026-12-07T17:40:00-03:00" },
  },
];

/** Use cases of `ai_routes` (BACKEND §16.1), in screen order. */
export type AiUseCase =
  "plannerReports" | "ownerChat" | "contractorChat" | "installerChat" | "installerFilter" | "worker";

export const aiUseCases: readonly AiUseCase[] = [
  "plannerReports",
  "ownerChat",
  "contractorChat",
  "installerChat",
  "installerFilter",
  "worker",
];

export interface AiRoute {
  useCase: AiUseCase;
  connectionId: string;
  /** Used automatically when the primary fails or hits its cap. */
  fallbackId: string | null;
}

export const aiRoutes: readonly AiRoute[] = [
  { useCase: "plannerReports", connectionId: "claude-reports", fallbackId: "deepseek-pro" },
  { useCase: "ownerChat", connectionId: "deepseek-pro", fallbackId: null },
  { useCase: "contractorChat", connectionId: "deepseek-flash", fallbackId: null },
  { useCase: "installerChat", connectionId: "deepseek-flash", fallbackId: null },
  { useCase: "installerFilter", connectionId: "deepseek-flash", fallbackId: null },
  { useCase: "worker", connectionId: "deepseek-flash", fallbackId: null },
];

const SPEND_MONTH = "2026-12";

/**
 * «Расход на ИИ в декабре: R$ 14,20 · дневной лимит на всё: R$ 10». The month
 * total is summed from `aiUsageDays` (src/demo/ai-usage.ts), the same rows as
 * Reports → Расход ИИ, so the two screens cannot disagree.
 */
export const aiSpend = {
  month: SPEND_MONTH,
  monthCents: sumCents(
    aiUsageDays.filter((d) => d.date.startsWith(`${SPEND_MONTH}-`)).map((d) => d.costCents),
  ),
  totalDailyCapCents: 1_000,
};

export interface TelegramBot {
  /** Filled from `getMe` on test (BACKEND §16.2); invented for the demo. */
  username: string;
  tokenLast4: string | null;
  status: "connected" | "notConnected";
}

export const telegramBot: TelegramBot = {
  username: "casaprumo_demo_bot",
  tokenLast4: "x7Qk",
  status: "connected",
};

export type RecipientStatus = "linked" | "linkSent" | "notLinked";

export interface TelegramRecipient {
  id: string;
  /** A person from `people` (src/demo/company.ts), or the team group chat. */
  personId: string | null;
  kind: "person" | "group";
  status: RecipientStatus;
  /** One-time code of the deep link `t.me/<bot>?start=<code>`; invented. */
  linkCode: string | null;
}

export const telegramRecipients: readonly TelegramRecipient[] = [
  { id: "tg-owner", personId: "owner", kind: "person", status: "linked", linkCode: null },
  {
    id: "tg-installer-1",
    personId: "installer-1",
    kind: "person",
    status: "linkSent",
    linkCode: "m1demo7f3a",
  },
  { id: "tg-team", personId: null, kind: "group", status: "notLinked", linkCode: null },
];

/** The 14 events of the mockup (BACKEND §16.3 has the full list for Phase B). */
export type NotificationEvent =
  | "newLead"
  | "pixReceived"
  | "unmatchedPayment"
  | "followUpDue"
  | "installerLate"
  | "review5"
  | "complaint"
  | "krBehind"
  | "trafficDrop"
  | "morningDigest"
  | "plannerReport"
  | "backupFailed"
  | "aiCapReached"
  | "newDeviceLogin";

export type Delivery = "instant" | "hourly" | "daily" | "weekly";
export const deliveries: readonly Delivery[] = ["instant", "hourly", "daily", "weekly"];

export type RecipientGroup = "owner" | "ownerAndInstaller";

export interface NotificationRule {
  event: NotificationEvent;
  enabled: boolean;
  recipients: RecipientGroup;
  delivery: Delivery;
  /** "HH:MM" for daily, a weekly slot id for weekly, null otherwise. */
  at: string | null;
  urgent: boolean;
}

export const notificationRules: readonly NotificationRule[] = [
  { event: "newLead", enabled: true, recipients: "owner", delivery: "instant", at: null, urgent: false },
  {
    event: "pixReceived",
    enabled: true,
    recipients: "ownerAndInstaller",
    delivery: "instant",
    at: null,
    urgent: false,
  },
  {
    event: "unmatchedPayment",
    enabled: true,
    recipients: "owner",
    delivery: "instant",
    at: null,
    urgent: true,
  },
  { event: "followUpDue", enabled: true, recipients: "owner", delivery: "daily", at: "09:00", urgent: false },
  {
    event: "installerLate",
    enabled: true,
    recipients: "owner",
    delivery: "instant",
    at: null,
    urgent: false,
  },
  {
    event: "review5",
    enabled: true,
    recipients: "ownerAndInstaller",
    delivery: "instant",
    at: null,
    urgent: false,
  },
  { event: "complaint", enabled: true, recipients: "owner", delivery: "instant", at: null, urgent: true },
  { event: "krBehind", enabled: true, recipients: "owner", delivery: "weekly", at: "mon0730", urgent: false },
  {
    event: "trafficDrop",
    enabled: false,
    recipients: "owner",
    delivery: "daily",
    at: "07:00",
    urgent: false,
  },
  {
    event: "morningDigest",
    enabled: true,
    recipients: "owner",
    delivery: "daily",
    at: "07:00",
    urgent: false,
  },
  {
    event: "plannerReport",
    enabled: true,
    recipients: "owner",
    delivery: "weekly",
    at: "mon0730fri1600",
    urgent: false,
  },
  { event: "backupFailed", enabled: true, recipients: "owner", delivery: "instant", at: null, urgent: true },
  { event: "aiCapReached", enabled: true, recipients: "owner", delivery: "instant", at: null, urgent: false },
  // On since B-09b sends it: a security alert, urgent, so it does not wait out the quiet hours (B-32b).
  {
    event: "newDeviceLogin",
    enabled: true,
    recipients: "owner",
    delivery: "instant",
    at: null,
    urgent: true,
  },
];

/** Local time zone and quiet hours (BACKEND §16.3). */
export const notificationTime = {
  timeZone: "America/Sao_Paulo",
  quietFrom: "21:00",
  quietTo: "07:00",
};

/** Times offered for a daily digest. */
export const dailyTimes: readonly string[] = [
  "06:30",
  "07:00",
  "08:00",
  "09:00",
  "10:00",
  "14:00",
  "16:00",
  "18:00",
];

export type WeeklySlotId = "mon0730" | "fri1600" | "mon0730fri1600";

/** Weekly slots: weekday (1 = Monday) and local time. */
export const weeklySlots: readonly { id: WeeklySlotId; at: readonly { weekday: number; time: string }[] }[] =
  [
    { id: "mon0730", at: [{ weekday: 1, time: "07:30" }] },
    { id: "fri1600", at: [{ weekday: 5, time: "16:00" }] },
    {
      id: "mon0730fri1600",
      at: [
        { weekday: 1, time: "07:30" },
        { weekday: 5, time: "16:00" },
      ],
    },
  ];
