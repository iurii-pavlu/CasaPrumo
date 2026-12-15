"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { StatusChip } from "@/components/blocks/status-chip";
import { Card, CardLabel } from "@/components/ui/card";
import type { SocialAccount } from "@/demo/social";
import type { SocialData } from "./data";
import { integrations, integrationStatus } from "@/features/settings/integrations";
import { followerChange } from "./logic";
import { NetworkName } from "./parts";

const number = new Intl.NumberFormat("pt-BR");
/** Phase A has no server `.env`: every adapter reports its mock (same rule as Settings → Интеграции). */
const noVariablesSet: ReadonlySet<string> = new Set();

/**
 * Connected accounts (S-18): handle, followers, the adapter status from
 * Settings → Интеграции and what limits the network.
 */
export function AccountsCard({
  accounts,
  followerWeeks,
  canOpenSettings,
}: {
  accounts: readonly SocialAccount[];
  followerWeeks: SocialData["followerWeeks"];
  canOpenSettings: boolean;
}) {
  const t = useTranslations("social.accounts");
  return (
    <Card className="gap-3 p-4" data-testid="social-accounts">
      <CardLabel>{t("title")}</CardLabel>
      <ul className="flex flex-col divide-y divide-border">
        {accounts.map((account) => {
          const integration = integrations.find((i) => i.id === account.provider);
          const status = integration ? integrationStatus(integration, noVariablesSet) : "mock";
          const followers = followerChange(followerWeeks, account.network);
          return (
            <li
              key={account.network}
              className="flex flex-col gap-1 py-2 first:pt-0 last:pb-0"
              data-testid={`account-${account.network}`}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="font-semibold">
                  <NetworkName network={account.network} />
                </span>
                <StatusChip tone={status === "configured" ? "green" : "neutral"}>
                  {t(`status.${status}`)}
                </StatusChip>
              </span>
              <span className="text-xs text-muted-foreground">
                {account.handle} ·{" "}
                {followers
                  ? t("followers", { count: followers.now, value: number.format(followers.now) })
                  : t("noFollowers")}
              </span>
              <span
                className={
                  account.constraint === "none"
                    ? "text-xs text-muted-foreground"
                    : "text-xs font-medium text-warning"
                }
              >
                {t(`constraints.${account.constraint}`)}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-muted-foreground">
        {t("footnote")}{" "}
        {canOpenSettings && (
          <Link href="/settings/integrations" className="text-primary hover:underline">
            {t("settingsLink")}
          </Link>
        )}
      </p>
    </Card>
  );
}
