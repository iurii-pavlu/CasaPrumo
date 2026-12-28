/**
 * The events feed of Marketing with the database (S-16, C-12): facts of the
 * last days that ask for one action, built by `src/server/marketing/events.ts`.
 * The demo keeps the five events of the mockup (`marketingEvents`).
 */
import type { MarketingEvent } from "@/demo/marketing";
import type { CityId, LocalizedText } from "@/demo/types";

/** Key results of Marketing that grow by counting, so a weekly pace makes sense. */
export type RiskMetric = "five_star_reviews" | "ig_ads_leads";

interface EventBase {
  id: string;
  /** São Paulo day, ISO date. */
  date: string;
  /** Null: the whole company. */
  cityId: CityId | null;
}

/** What an event says about its order; `client` is null when the client's data was deleted or never known. */
interface OrderFacts {
  client: string | null;
  /** The order's short description; null without an order. */
  title: string | null;
  /** "#0145"; null when there is no order to open. */
  order: string | null;
}

export type LiveEvent = EventBase &
  (
    | ({
        type: "lead";
        district: string | null;
        source: LocalizedText;
        /** A lead of the Instagram bot whose phone is not known yet: no client and no order (C-09). */
        noPhoneYet: boolean;
      } & OrderFacts)
    | ({
        type: "paid";
        amountCents: number | null;
        /** Marked paid by the owner without the money recorded (invariant 2). */
        byHand: boolean;
      } & OrderFacts)
    | ({ type: "review" } & OrderFacts)
    | ({
        type: "complaint";
        caseId: string;
        description: string;
        /** Answer the client by then (instant). */
        dueAt: string;
        overdue: boolean;
      } & OrderFacts)
    | {
        type: "risk";
        metric: RiskMetric;
        label: LocalizedText;
        current: number;
        target: number;
        /** How many a week are needed from now on to reach the target. */
        perWeek: number;
      }
  );

export type MarketingFeed =
  | { kind: "demo"; events: readonly MarketingEvent[] }
  | {
      kind: "live";
      events: readonly LiveEvent[];
      /** True when only the newest were kept. */
      more: boolean;
    };

/** The page an event opens; null when nothing can be opened, or the action stays on this screen. */
export function eventHref(e: LiveEvent): string | null {
  if (e.type === "risk") return e.metric === "five_star_reviews" ? "/jobs" : null;
  if (e.type === "complaint") return `/orders?tab=cases&case=${encodeURIComponent(e.caseId)}`;
  return e.order === null ? null : `/orders?order=${encodeURIComponent(e.order.replace(/^#/, ""))}`;
}

const DAY_MS = 86_400_000;

/** How many a week from `today` to the last day (both included) reach the target; whole, rounded up. */
export function neededPerWeek(current: number, target: number, today: string, endsOn: string): number {
  const days = Math.max(1, (Date.parse(endsOn) - Date.parse(today)) / DAY_MS + 1);
  const weeks = Math.max(1, days / 7);
  return Math.max(0, Math.ceil((target - current) / weeks));
}
