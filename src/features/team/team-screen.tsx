"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { KrProgress } from "@/components/blocks/kr-progress";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useDemoRole } from "@/components/shell/demo-role";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import type { TeamData } from "./data";
import { teamFor } from "./logic";
import { Avatar, MemberStatusChip } from "./parts";

/**
 * Team (S-15, docs/03_screens.md): photo, name, position, grade, monthly
 * target progress and status. Rankings between people are off by default
 * (docs/PLANNER_DEV.md §5.6), so the list keeps the seed order and shows no
 * places. Owner only.
 */
export function TeamScreen({ data }: { data: TeamData }) {
  const t = useTranslations("team");
  const tGrades = useTranslations("installer.grades");
  const locale = useLocale();
  const [role] = useDemoRole();
  const rows = teamFor(role, data);
  const ranked = rows.some((r) => r.place !== undefined);

  return (
    <ScreenState
      skeleton={
        <div className="flex flex-col gap-3">
          <SkeletonBlock className="h-16" />
          {[0, 1, 2, 3].map((i) => (
            <SkeletonBlock key={i} className="h-20" />
          ))}
        </div>
      }
      isEmpty={rows.length === 0}
      empty={{ text: t("empty") }}
      errorText={t("error")}
    >
      <div className="flex flex-col gap-3">
        <Card className="gap-1 p-4">
          <h1 className="text-lg font-semibold">{t("title")}</h1>
          <p className="text-sm text-muted-foreground" data-testid="team-summary">
            {t("summary", { count: rows.length })} · {ranked ? t("rankingsOn") : t("rankingsOff")}
          </p>
        </Card>

        <ul className="flex flex-col gap-2" data-testid="team-list">
          {rows.map(({ person, member, place }) => {
            const name = person.displayName[locale];
            const target = member.monthlyTarget;
            return (
              <li key={person.id}>
                <Link
                  href={`/team/${person.id}`}
                  aria-label={t("openCard", { name })}
                  className="block rounded-xl focus-visible:outline-2 focus-visible:outline-primary"
                >
                  <Card className="grid gap-3 p-4 transition-colors hover:bg-surface lg:grid-cols-[minmax(0,2fr)_8rem_minmax(0,2fr)_8rem] lg:items-center">
                    <div className="flex min-w-0 items-center gap-3">
                      {place !== undefined && (
                        <span className="text-sm font-bold text-muted-foreground">#{place}</span>
                      )}
                      <Avatar name={name} />
                      <div className="flex min-w-0 flex-col">
                        <b className="truncate text-sm font-semibold">{name}</b>
                        <span className="truncate text-[13px] text-muted-foreground">
                          {member.position[locale]}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 lg:contents">
                      <span>
                        {member.grade ? (
                          <Badge variant="info">{tGrades(member.grade)}</Badge>
                        ) : (
                          <span className="text-[13px] text-muted-foreground">{t("noGrade")}</span>
                        )}
                      </span>
                      <div className="min-w-40 flex-1">
                        {target ? (
                          <KrProgress
                            label={t("monthlyTarget")}
                            valueText={t("targetValue", target)}
                            progress={target.done / target.target}
                          />
                        ) : (
                          <span className="text-[13px] text-muted-foreground">{t("noTarget")}</span>
                        )}
                      </div>
                      <span className="lg:justify-self-end">
                        <MemberStatusChip status={member.status} />
                      </span>
                    </div>
                  </Card>
                </Link>
              </li>
            );
          })}
        </ul>
        <p className="text-xs text-muted-foreground">{t("footnote")}</p>
      </div>
    </ScreenState>
  );
}
