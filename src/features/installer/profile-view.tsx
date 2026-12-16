"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Check } from "lucide-react";
import { LocaleSwitch } from "@/components/common/locale-switch";
import { useDemoRole } from "@/components/shell/demo-role";
import { useSignedInViewer } from "@/components/shell/viewer-context";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { SignOutButton } from "@/features/auth/sign-out-button";
import { formatDate } from "@/lib/dates";
import { formatMoneyWhole, splitMinutes } from "@/lib/format";
import { useWorkday } from "./workday-context";

/** The installer's own profile: grade, skills, month and payouts. No company figures (S-28 Perfil). */
export function ProfileView() {
  const t = useTranslations("installer.profile");
  const tInst = useTranslations("installer");
  const tAccount = useTranslations("account");
  const [, setRole] = useDemoRole();
  // The switch to the owner's panel is a demo shortcut; signed in, the role is the account's (B-10).
  const demo = useSignedInViewer() === null;
  const { data, state } = useWorkday();
  const { grade, monthlyTarget, skills, month, payout } = data.profile;
  const worked = splitMinutes(month.minutesWorked);

  return (
    <>
      <Card className="gap-1 p-4">
        <h1 className="text-lg font-bold">{data.profile.name ?? t("title")}</h1>
        <span className="text-sm text-muted-foreground">
          {grade && monthlyTarget !== null
            ? `${tInst("monthlyTarget", { grade: tInst(`grades.${grade}`) })} · ${tInst("monthlyTargetValue", { done: state.doneThisMonth, target: monthlyTarget })}`
            : tInst("monthlyDoneValue", { done: state.doneThisMonth })}
        </span>
      </Card>

      {skills.length > 0 && (
        <Card className="gap-2 p-4">
          <CardLabel>{t("skillsTitle")}</CardLabel>
          <ul className="flex flex-wrap gap-1.5">
            {skills.map((s) => (
              <li key={s.id}>
                <Badge variant={s.confirmed ? "success" : "neutral"}>
                  {s.confirmed && <Check aria-hidden="true" />}
                  {t(`skills.${s.id}`)}
                  {!s.confirmed && ` · ${t("skillPending")}`}
                </Badge>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="gap-2 p-4" data-testid="profile-month">
        <CardLabel>{demo ? t("monthTitle") : t("thisMonth")}</CardLabel>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
          <dt className="text-muted-foreground">{t("jobsDone")}</dt>
          <dd className="text-right font-semibold">{state.doneThisMonth}</dd>
          <dt className="text-muted-foreground">{t("hoursWorked")}</dt>
          <dd className="text-right font-semibold">{t("hoursValue", worked)}</dd>
          <dt className="text-muted-foreground">{t("onTime")}</dt>
          <dd className="text-right font-semibold">
            {t("onTimeValue", { onTime: month.onTimeJobs, total: month.jobsWorked })}
          </dd>
          {month.fiveStarReviews !== null && (
            <>
              <dt className="text-muted-foreground">{t("reviews")}</dt>
              <dd className="text-right font-semibold">{month.fiveStarReviews}</dd>
            </>
          )}
        </dl>
      </Card>

      <Card className="gap-2 p-4" data-testid="profile-payout">
        <CardLabel>{t("payoutTitle")}</CardLabel>
        {payout ? (
          <>
            <b className="text-[22px] font-bold">{formatMoneyWhole(payout.accruedCents)}</b>
            <span className="text-sm text-muted-foreground">
              {t("nextPayout", { date: formatDate(payout.nextPayoutDate) })}
            </span>
          </>
        ) : (
          <span className="text-sm text-muted-foreground">{t("noPayout")}</span>
        )}
      </Card>

      <Card className="flex-row items-center justify-between gap-3 p-4">
        <span className="text-sm font-semibold">{t("language")}</span>
        <LocaleSwitch />
      </Card>

      <Button asChild size="touch" variant="outline">
        <Link href="/m/seguranca" data-testid="security-link">
          {tAccount("link")}
        </Link>
      </Button>
      {demo && (
        <Button asChild size="touch" variant="outline">
          <Link href="/goals" onClick={() => setRole("owner")}>
            {tInst("profileSwitchRole")}
          </Link>
        </Button>
      )}
      <SignOutButton withIcon className={buttonVariants({ size: "touch", variant: "ghost" })} />
    </>
  );
}
