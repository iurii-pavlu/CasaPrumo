"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { ArrowLeft, Check } from "lucide-react";
import { KpiTile } from "@/components/blocks/kpi-tile";
import { KrProgress } from "@/components/blocks/kr-progress";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useDemoRole } from "@/components/shell/demo-role";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { teamSettings } from "@/demo/team";
import { formatDate } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import type { TeamData } from "./data";
import { personCardFor } from "./logic";
import { Avatar, MemberStatusChip } from "./parts";

/**
 * Person card (S-15): grade, monthly target, stats from verified events,
 * skills matrix, pay model and tools issued. Read-only in Phase A. The pay
 * model shows its type only; the rate lives in Settings → Company (A-28) and
 * payouts in Finance → Выплаты.
 */
export function PersonCard({ id, data }: { id: string; data: TeamData }) {
  const t = useTranslations("team.card");
  const tTeam = useTranslations("team");
  const tGrades = useTranslations("installer.grades");
  const tSkills = useTranslations("installer.profile.skills");
  const tRoles = useTranslations("shell.roles");
  const tModels = useTranslations("finance.payouts.models");
  const locale = useLocale();
  const [role] = useDemoRole();
  const card = personCardFor(role, id, data);

  const back = (
    <Button asChild variant="ghost" size="sm" className="self-start">
      <Link href="/team">
        <ArrowLeft aria-hidden="true" />
        {t("back")}
      </Link>
    </Button>
  );

  return (
    <ScreenState
      skeleton={
        <div className="flex flex-col gap-3">
          <SkeletonBlock className="h-24" />
          <SkeletonBlock className="h-40" />
        </div>
      }
      isEmpty={card === null}
      empty={{ text: tTeam("empty") }}
      errorText={tTeam("error")}
    >
      {card && (
        <div className="flex flex-col gap-3" data-testid="person-card">
          {back}
          <Card className="flex-row items-center gap-4 p-4">
            <Avatar name={card.person.displayName[locale]} size="lg" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <h1 className="text-lg font-semibold">{card.person.displayName[locale]}</h1>
              <span className="text-sm text-muted-foreground">
                {card.member.position[locale]} · {tRoles(card.person.role)}
              </span>
              <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
                {card.member.grade && <Badge variant="info">{tGrades(card.member.grade)}</Badge>}
                <MemberStatusChip status={card.member.status} />
                <span>{t("since", { date: formatDate(card.member.since) })}</span>
              </div>
            </div>
          </Card>

          {card.stats === null ? (
            <Card className="p-4">
              <p className="text-sm text-muted-foreground" data-testid="person-no-stats">
                {t("noStats")}
              </p>
            </Card>
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              {card.member.monthlyTarget && (
                <Card className="gap-3 p-4 lg:col-span-2" data-testid="person-target">
                  <CardLabel>{t("targetTitle")}</CardLabel>
                  <KrProgress
                    label={tTeam("monthlyTarget")}
                    valueText={tTeam("targetValue", card.member.monthlyTarget)}
                    progress={card.member.monthlyTarget.done / card.member.monthlyTarget.target}
                  />
                </Card>
              )}

              <section className="flex flex-col gap-2 lg:col-span-2" data-testid="person-stats">
                <h2 className="text-sm font-semibold">{t("statsTitle")}</h2>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
                  <KpiTile label={t("stats.jobs")} value={String(card.stats.jobsDone)} />
                  <KpiTile label={t("stats.revenue")} value={formatMoneyWhole(card.stats.revenueCents)} />
                  <KpiTile
                    label={t("stats.averageTicket")}
                    value={formatMoneyWhole(card.stats.averageTicketCents)}
                  />
                  <KpiTile
                    label={t("stats.rating")}
                    value={
                      card.stats.ratingTenths === null
                        ? "—"
                        : (card.stats.ratingTenths / 10).toLocaleString(locale, {
                            minimumFractionDigits: 1,
                          })
                    }
                    sub={t("stats.reviews", { count: card.stats.reviews })}
                  />
                  <KpiTile label={t("stats.punctuality")} value={`${card.stats.punctualityPct}%`} />
                  <KpiTile label={t("stats.rework")} value={`${card.stats.reworkPct}%`} />
                </div>
                <p className="text-xs text-muted-foreground">{t("statsFootnote")}</p>
              </section>

              <Card className="gap-2 p-4" data-testid="person-skills">
                <CardLabel>{t("skillsTitle")}</CardLabel>
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1 font-medium">{t("skillCol")}</th>
                      <th className="py-1 text-right font-medium">{t("skillJobsCol")}</th>
                      <th className="py-1 text-right font-medium">{t("skillStatusCol")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {card.skills.map((s) => (
                      <tr key={s.id} className="border-t border-border">
                        <td className="py-1.5">{tSkills(s.id)}</td>
                        <td className="py-1.5 text-right tabular-nums">{s.jobs}</td>
                        <td className="py-1.5 text-right">
                          {s.confirmed ? (
                            <Badge variant="success">
                              <Check aria-hidden="true" />
                              {t("skillConfirmed")}
                            </Badge>
                          ) : (
                            <Badge variant="neutral">
                              {t("skillNeeds", { count: teamSettings.skillConfirmJobs - s.jobs })}
                            </Badge>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="text-xs text-muted-foreground">
                  {t("skillsFootnote", { count: teamSettings.skillConfirmJobs })}
                </p>
              </Card>

              <div className="flex flex-col gap-3">
                <Card className="gap-2 p-4" data-testid="person-pay">
                  <CardLabel>{t("payTitle")}</CardLabel>
                  {card.payModel ? (
                    <>
                      <b className="text-sm font-semibold">{tModels(card.payModel.type)}</b>
                      <span className="text-[13px] text-muted-foreground">
                        {t("payFrom", { date: formatDate(card.payModel.effectiveFrom) })}
                      </span>
                      <Link
                        href="/finance?tab=payouts"
                        className="text-sm font-medium text-primary underline"
                      >
                        {t("payLink")}
                      </Link>
                    </>
                  ) : (
                    <span className="text-sm text-muted-foreground">{t("payNone")}</span>
                  )}
                </Card>

                <Card className="gap-2 p-4" data-testid="person-tools">
                  <CardLabel>{t("toolsTitle")}</CardLabel>
                  {card.tools.length === 0 ? (
                    <span className="text-sm text-muted-foreground">{t("toolsNone")}</span>
                  ) : (
                    <ul className="flex flex-col gap-1.5 text-sm">
                      {card.tools.map((tool) => (
                        <li key={tool.id} className="flex justify-between gap-3">
                          <span>
                            {tool.name[locale]} <span className="text-muted-foreground">· {tool.serial}</span>
                          </span>
                          <span className="shrink-0 text-muted-foreground">
                            {tool.issuedAt && t("toolIssued", { date: formatDate(tool.issuedAt) })}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              </div>
            </div>
          )}
        </div>
      )}
    </ScreenState>
  );
}
