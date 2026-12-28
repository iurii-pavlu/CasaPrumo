/**
 * Answers in the shape Meta's documentation shows for `act_<id>/insights`
 * (28/12/2026), with invented campaigns and amounts. The real service replaces
 * the UNVERIFIED parts at the switch-on (docs/BACKEND.md §20.1).
 */
import type { AdsRequest, AdsResponse, AdsTransport } from "../transport";

export const META_ENV = {
  META_APP_ID: "1000000000000001",
  META_APP_SECRET: "test-app-secret",
  META_ACCESS_TOKEN: "test-access-token",
  META_AD_ACCOUNT_ID: "act_2000000000000002",
};

export type MetaRow = Record<string, unknown>;

export const metaRow = (
  id: string,
  name: string,
  date: string,
  spend: string,
  more: MetaRow = {},
): MetaRow => ({
  account_currency: "BRL",
  campaign_id: id,
  campaign_name: name,
  date_start: date,
  date_stop: date,
  spend,
  impressions: "1000",
  inline_link_clicks: "20",
  actions: [
    { action_type: "link_click", value: "20" },
    { action_type: "onsite_conversion.messaging_conversation_started_7d", value: "3" },
  ],
  ...more,
});

/** One page; with `after` Meta also gives a ready address, here with a token as it may hold one. */
export const metaPage = (data: readonly unknown[], after?: string): AdsResponse => ({
  status: 200,
  body: JSON.stringify({
    data,
    paging: {
      cursors: { before: "BEFORE", after: after ?? "LAST" },
      ...(after && {
        next: `https://graph.facebook.com/v26.0/act_1/insights?access_token=test-access-token&after=${after}`,
      }),
    },
  }),
});

export const metaAccount = (more: MetaRow = {}): AdsResponse => ({
  status: 200,
  body: JSON.stringify({ currency: "BRL", timezone_name: "America/Sao_Paulo", id: "act_1", ...more }),
});

export const metaTotal = (date: string, spend: string, more: MetaRow = {}): MetaRow => ({
  account_currency: "BRL",
  date_start: date,
  date_stop: date,
  spend,
  ...more,
});

/**
 * A whole read: the account, the campaigns on one page, the account's days.
 * The totals are the readable campaigns' own sums unless given.
 */
export function metaRead(rows: readonly MetaRow[], totals?: readonly MetaRow[]): AdsResponse[] {
  const sums = new Map<string, number>();
  for (const { date_start: date, spend } of rows)
    sums.set(String(date), (sums.get(String(date)) ?? 0) + Math.round((Number(spend) || 0) * 100));
  const own = [...sums].map(([date, cents]) => metaTotal(date, (cents / 100).toFixed(2)));
  return [metaAccount(), metaPage(rows), metaPage(totals ?? own)];
}

export const metaFailure = (status: number, code: number, message = "Meta's own words"): AdsResponse => ({
  status,
  body: JSON.stringify({ error: { message, type: "OAuthException", code, fbtrace_id: "A1" } }),
});

/** Answers in order, and keeps what was asked. */
export function recorded(...answers: AdsResponse[]): { transport: AdsTransport; asked: AdsRequest[] } {
  const asked: AdsRequest[] = [];
  return {
    asked,
    transport: async (request) => {
      asked.push(request);
      const answer = answers[asked.length - 1];
      if (!answer) throw new Error("asked for more pages than were recorded");
      return answer;
    },
  };
}
