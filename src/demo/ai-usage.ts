/**
 * AI usage behind Reports → Расход ИИ (S-23), shaped like `ai_usage_daily`
 * in docs/BACKEND.md §2: `user_id, date, model, questions, tokens_in,
 * tokens_out, cost_cents, refused_by_filter`. Invented demo data.
 *
 * The one source of AI spend: Settings → «ИИ и уведомления» (A-26) reads its
 * month total from these rows (`aiSpend` in settings.ts), so both screens
 * show the same figure. Agrees with docs/mockups/Settings.dc.html: December
 * so far (01–07/12) R$ 14,20 = Claude reports R$ 9,80 + DeepSeek chats
 * R$ 4,40; the daily cap for everything (`aiSpend.totalDailyCapCents`) is
 * R$ 10 and was never reached; the most expensive day is Friday 04/12
 * (weekly review). The installer asked 8 of 20 questions today, the line in
 * his app (A-14).
 */
import { deepFreeze } from "./freeze";
import type { AiConnection } from "./settings";

/** `id` of a connection in `aiConnections` (Settings → ИИ и уведомления). */
export type AiModelId = AiConnection["id"];

export interface AiUsageDay {
  /** `people[].id` from company.ts. */
  userId: string;
  /** ISO date, São Paulo. */
  date: string;
  model: AiModelId;
  /** Questions asked, refused ones included. */
  questions: number;
  tokensIn: number;
  tokensOut: number;
  /** Integer centavos. */
  costCents: number;
  /** Refused by the installer pre-filter without calling the model (PLANNER_DEV §5.12). */
  refusedByFilter: number;
}

/** Installer chat quota per installer per day (PLANNER_DEV §5.12). */
export const installerDailyQuestions = 20;

/** Month shown on the tab: December so far, up to the demo's today. */
export const aiUsagePeriod = { from: "2026-12-01", to: "2026-12-07" } as const;

const OWNER = "owner";
const INSTALLER = "installer-1";

const ownerChat = (date: string, questions: number, costCents: number): AiUsageDay => ({
  userId: OWNER,
  date,
  model: "deepseek-pro",
  questions,
  tokensIn: questions * 2_400,
  tokensOut: questions * 350,
  costCents,
  refusedByFilter: 0,
});

const report = (date: string, tokensIn: number, tokensOut: number, costCents: number): AiUsageDay => ({
  userId: OWNER,
  date,
  model: "claude-reports",
  questions: 1,
  tokensIn,
  tokensOut,
  costCents,
  refusedByFilter: 0,
});

const installerChat = (date: string, questions: number, refused: number, costCents: number): AiUsageDay => ({
  userId: INSTALLER,
  date,
  model: "deepseek-flash",
  questions,
  tokensIn: (questions - refused) * 900,
  tokensOut: (questions - refused) * 110,
  costCents,
  refusedByFilter: refused,
});

export const aiUsageDays: readonly AiUsageDay[] = deepFreeze([
  ownerChat("2026-12-01", 6, 40),
  installerChat("2026-12-01", 9, 1, 25),
  ownerChat("2026-12-02", 5, 35),
  report("2026-12-02", 18_400, 2_300, 150),
  installerChat("2026-12-02", 11, 2, 30),
  ownerChat("2026-12-03", 7, 50),
  installerChat("2026-12-03", 9, 0, 25),
  ownerChat("2026-12-04", 9, 60),
  report("2026-12-04", 61_200, 8_900, 520),
  installerChat("2026-12-04", 12, 1, 35),
  ownerChat("2026-12-05", 3, 20),
  installerChat("2026-12-05", 7, 1, 20),
  ownerChat("2026-12-06", 2, 15),
  ownerChat("2026-12-07", 8, 55),
  report("2026-12-07", 38_600, 5_200, 310),
  installerChat("2026-12-07", 8, 1, 30),
]);
