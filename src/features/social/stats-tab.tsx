"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { KpiTile } from "@/components/blocks/kpi-tile";
import { Card, CardLabel } from "@/components/ui/card";
import { socialNetworks, type PostStats, type SocialNetworkId, type SocialPost } from "@/demo/social";
import type { Locale } from "@/i18n/config";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import {
  engagementPercent,
  followerChange,
  networkPeriod,
  postDate,
  publishedPosts,
  statKeys,
  statTotals,
  type StatKey,
} from "./logic";
import type { SocialData } from "./data";
import { NetworkName } from "./parts";

const number = new Intl.NumberFormat("pt-BR");
const show = (v: number | null) => (v === null ? "—" : number.format(v));
const ddmm = (iso: string) => formatDate(iso).slice(0, 5);

type Row = SocialPost & { stats: PostStats };

/** Статистика (S-18): week by network (as on Marketing), per-post counters, followers by week. */
export function StatsTab({
  posts,
  ownOnly = false,
  onOpen,
  followerWeeks,
  period: marketingPeriod,
}: {
  posts: readonly SocialPost[];
  followerWeeks: SocialData["followerWeeks"];
  /** The week the network table sums. */
  period: SocialData["period"];
  /** A content contractor's own posts: no company followers, week figures of own posts only. */
  ownOnly?: boolean;
  onOpen: (post: SocialPost) => void;
}) {
  const t = useTranslations("social.stats");
  const tNet = useTranslations("social.networks");
  const locale = useLocale() as Locale;
  const [network, setNetwork] = useState<SocialNetworkId | "all">("all");

  const week = networkPeriod(posts, marketingPeriod);
  const weekReach = week.reduce((n, r) => n + r.reach, 0);
  const weekPosts = week.reduce((n, r) => n + r.posts, 0);
  const instagram = followerChange(followerWeeks, "instagram");
  const rows = publishedPosts(posts, network);
  const totals = statTotals(rows);
  const period = `${ddmm(marketingPeriod.from)}–${ddmm(marketingPeriod.to)}`;

  const statColumn = (key: StatKey): Column<Row> => ({
    id: key,
    header: t(`columns.${key}`),
    align: "right",
    sortValue: (r) => r.stats[key],
    cell: (r) => show(r.stats[key]),
  });

  const columns: Column<Row>[] = [
    {
      id: "date",
      header: t("columns.date"),
      sortValue: (r) => r.at,
      cell: (r) => <span className="tabular-nums">{ddmm(postDate(r))}</span>,
    },
    { id: "network", header: t("columns.network"), cell: (r) => <NetworkName network={r.network} /> },
    {
      id: "post",
      header: t("columns.post"),
      cell: (r) => (
        <button
          type="button"
          className="text-left font-medium text-primary hover:underline"
          onClick={() => onOpen(r)}
        >
          {r.title[locale]}
        </button>
      ),
    },
    ...statKeys.map(statColumn),
    {
      id: "engagement",
      header: t("columns.engagement"),
      align: "right",
      sortValue: (r) => engagementPercent(r.stats),
      cell: (r) => {
        const value = engagementPercent(r.stats);
        return value === null ? "—" : `${value}%`;
      },
    },
  ];

  return (
    <div className="flex flex-col gap-3" data-testid="social-stats">
      <div className="grid gap-3 sm:grid-cols-3">
        {ownOnly ? (
          <KpiTile
            label={t("kpi.ownPublished")}
            value={String(publishedPosts(posts, "all").length)}
            sub={t("kpi.ownViews", {
              value: number.format(statTotals(publishedPosts(posts, "all")).views ?? 0),
            })}
          />
        ) : (
          <KpiTile
            label={t("kpi.followers")}
            value={instagram ? number.format(instagram.now) : "—"}
            sub={instagram ? t("kpi.followersSub", { change: `+${instagram.change}` }) : undefined}
            delta={instagram?.change}
          />
        )}
        <KpiTile
          label={t("kpi.weekReach", { period })}
          value={number.format(weekReach)}
          sub={t("kpi.weekPosts", { count: weekPosts })}
        />
        <KpiTile
          label={t("kpi.scheduled")}
          value={String(posts.filter((p) => p.status === "scheduled").length)}
          sub={t("kpi.drafts", { count: posts.filter((p) => p.status === "draft").length })}
        />
      </div>

      <Card className="gap-2 p-4" data-testid="social-week">
        <CardLabel>{t(ownOnly ? "weekTitleOwn" : "weekTitle", { period })}</CardLabel>
        <ul className="flex flex-col gap-1 text-[13px]">
          {week.map((r) => (
            <li
              key={r.network}
              className="flex items-center justify-between gap-2"
              data-testid={`week-${r.network}`}
            >
              <NetworkName network={r.network} />
              <span className="tabular-nums">
                {t("weekRow", { count: r.posts, reach: number.format(r.reach) })}
              </span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">{t(ownOnly ? "weekNoteOwn" : "weekNote")}</p>
      </Card>

      <Card className="gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardLabel>{t("postsTitle")}</CardLabel>
          <div className="flex flex-wrap gap-1" role="group" aria-label={t("filter")}>
            {(["all", ...socialNetworks] as const).map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={network === id}
                onClick={() => setNetwork(id)}
                className={cn(
                  "min-h-9 rounded-full border px-3 text-xs",
                  network === id ? "border-primary bg-accent-soft text-primary" : "border-border bg-card",
                )}
              >
                {id === "all" ? t("filterAll") : tNet(id)}
              </button>
            ))}
          </div>
        </div>

        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="stats-empty">
            {t("noPosts")}
          </p>
        ) : (
          <>
            <div className="hidden md:block" data-testid="stats-table">
              <DataTable
                columns={columns}
                rows={rows}
                rowKey={(r) => r.id}
                initialSort={{ columnId: "date", dir: "desc" }}
                totals={{
                  date: t("total"),
                  ...Object.fromEntries(statKeys.map((k) => [k, show(totals[k])])),
                }}
                footnote={t("footnote")}
              />
            </div>
            <ul className="flex flex-col gap-2 md:hidden" data-testid="stats-cards">
              {rows.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => onOpen(r)}
                    className="flex w-full flex-col gap-1 rounded-xl border border-border bg-card p-3 text-left"
                  >
                    <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <NetworkName network={r.network} />
                      <span className="tabular-nums">{ddmm(postDate(r))}</span>
                    </span>
                    <b className="font-semibold">{r.title[locale]}</b>
                    <span className="flex flex-wrap gap-x-3 text-xs tabular-nums">
                      <span>
                        {t("columns.views")}: {show(r.stats.views)}
                      </span>
                      <span>
                        {t("columns.reach")}: {show(r.stats.reach)}
                      </span>
                      <span>
                        {t("columns.likes")}: {show(r.stats.likes)}
                      </span>
                      <span>
                        {t("columns.saves")}: {show(r.stats.saves)}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
              <li className="px-1 text-xs text-muted-foreground">{t("footnote")}</li>
            </ul>
          </>
        )}
      </Card>

      {!ownOnly && (
        <Card className="gap-3 p-4" data-testid="social-followers">
          <CardLabel>{t("followersTitle")}</CardLabel>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-[13px]">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="py-1 pr-2 font-medium">{t("columns.network")}</th>
                  {followerWeeks.map((w) => (
                    <th key={w.week} className="px-2 py-1 text-right font-medium tabular-nums">
                      {ddmm(w.week)}
                    </th>
                  ))}
                  <th className="py-1 pl-2 text-right font-medium">{t("followersChange")}</th>
                </tr>
              </thead>
              <tbody>
                {socialNetworks.map((id) => {
                  const change = followerChange(followerWeeks, id);
                  const first = followerWeeks[0].counts[id];
                  return (
                    <tr key={id} className="border-t border-border" data-testid={`followers-${id}`}>
                      <td className="py-1.5 pr-2">
                        <NetworkName network={id} />
                      </td>
                      {followerWeeks.map((w) => (
                        <td key={w.week} className="px-2 py-1.5 text-right tabular-nums">
                          {show(w.counts[id])}
                        </td>
                      ))}
                      <td className="py-1.5 pl-2 text-right tabular-nums text-success">
                        {change && first !== null ? `+${number.format(change.now - first)}` : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">{t("followersNote")}</p>
        </Card>
      )}
    </div>
  );
}
