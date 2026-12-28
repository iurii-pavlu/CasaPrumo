/**
 * Settings → «Интеграции» (S-24, A-28b): one row per adapter of
 * docs/PLANNER_DEV.md §6 ("each integration = an adapter behind an
 * interface"). Every adapter runs on its mock until the owner puts the values
 * of its variables into the server `.env` (docs/06_roadmap.md, Phase B).
 *
 * The panel never takes a secret for these: there is no input, no stored
 * value, only the variable names. The status reads which names are set,
 * never their values. AI keys and the Telegram bot token are different:
 * they are typed in «ИИ и уведомления» and kept encrypted (BACKEND.md §16).
 */
import type { Role } from "@/demo/types";
import { canAccess } from "@/lib/permissions";

export type IntegrationId =
  "inter" | "meta" | "googleAds" | "ga4" | "googleBusiness" | "manychat" | "tiktok" | "youtube" | "smtp";

export interface EnvVar {
  name: string;
  /** A password, token or key path: only in `.env`, never shown or logged. */
  secret: boolean;
}

export interface Integration {
  id: IntegrationId;
  /** Roadmap task that builds the real adapter (docs/06_roadmap.md). */
  task: string;
  envVars: readonly EnvVar[];
}

const v = (name: string, secret = true): EnvVar => ({ name, secret });

/** In the order of the S-24 spec. Names match `.env.example`. */
export const integrations: readonly Integration[] = [
  {
    id: "inter",
    task: "B-22",
    envVars: [
      v("INTER_CLIENT_ID", false),
      v("INTER_CLIENT_SECRET"),
      v("INTER_CERT_PATH"),
      v("INTER_KEY_PATH"),
      v("INTER_PIX_KEY", false),
      v("INTER_WEBHOOK_SECRET"),
    ],
  },
  {
    id: "meta",
    task: "C-20",
    envVars: [
      v("META_APP_ID", false),
      v("META_APP_SECRET"),
      v("META_ACCESS_TOKEN"),
      v("META_AD_ACCOUNT_ID", false),
    ],
  },
  {
    id: "googleAds",
    task: "C1",
    envVars: [
      v("GOOGLE_ADS_DEVELOPER_TOKEN"),
      v("GOOGLE_ADS_CLIENT_ID", false),
      v("GOOGLE_ADS_CLIENT_SECRET"),
      v("GOOGLE_ADS_REFRESH_TOKEN"),
      v("GOOGLE_ADS_CUSTOMER_ID", false),
    ],
  },
  { id: "ga4", task: "C2", envVars: [v("GA4_PROPERTY_ID", false), v("GA4_SERVICE_ACCOUNT_KEY_PATH")] },
  {
    id: "googleBusiness",
    task: "D5",
    envVars: [
      v("GBP_CLIENT_ID", false),
      v("GBP_CLIENT_SECRET"),
      v("GBP_REFRESH_TOKEN"),
      v("GBP_ACCOUNT_ID", false),
    ],
  },
  { id: "manychat", task: "C-09", envVars: [v("MANYCHAT_WEBHOOK_SECRET")] },
  {
    id: "tiktok",
    task: "D5",
    envVars: [v("TIKTOK_CLIENT_KEY", false), v("TIKTOK_CLIENT_SECRET"), v("TIKTOK_REFRESH_TOKEN")],
  },
  {
    id: "youtube",
    task: "D5",
    envVars: [v("YOUTUBE_CLIENT_ID", false), v("YOUTUBE_CLIENT_SECRET"), v("YOUTUBE_REFRESH_TOKEN")],
  },
  {
    id: "smtp",
    task: "D3",
    envVars: [
      v("SMTP_HOST", false),
      v("SMTP_PORT", false),
      v("SMTP_USER", false),
      v("SMTP_PASSWORD"),
      v("SMTP_FROM", false),
    ],
  },
];

/** Settings is owner-only; other roles get no rows even if a screen forgets to hide the tab. */
export function integrationsFor(role: Role): readonly Integration[] {
  return canAccess(role, "settings") ? integrations : [];
}

/**
 * `mock` until every variable is set, then `configured` (Phase B: until the
 * adapter's own test passes). Takes the set names only: the caller never
 * passes a value. The prototype passes an empty set.
 */
export type IntegrationStatus = "mock" | "partial" | "configured";

export function integrationStatus(
  integration: Integration,
  setNames: ReadonlySet<string>,
): IntegrationStatus {
  const set = integration.envVars.filter((e) => setNames.has(e.name)).length;
  if (set === 0) return "mock";
  return set === integration.envVars.length ? "configured" : "partial";
}
