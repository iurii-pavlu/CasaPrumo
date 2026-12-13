"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useDemoRole } from "@/components/shell/demo-role";
import { Card, CardLabel } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { integrationStatus, integrationsFor } from "./integrations";

const statusTone = {
  mock: "bg-[#FFF4E0] text-[#8A5200]",
  partial: "bg-[#FFF4E0] text-[#8A5200]",
  configured: "bg-[#E6F3EC] text-success",
} as const;

/** The prototype has no server: no variable is set, every adapter is on its mock. */
const setNames: ReadonlySet<string> = new Set();

/**
 * Settings → «Интеграции» (S-24 `GUESS`, A-28b): one row per adapter with its
 * status and the `.env` variable names to fill. There is no secret field on
 * this tab, by design: the values go into the server `.env` only.
 */
export function IntegrationsTab() {
  const t = useTranslations("integrationSettings");
  const [role] = useDemoRole();
  const rows = integrationsFor(role);

  return (
    <ScreenState skeleton={<SkeletonBlock className="h-96" />} empty={{ text: t("empty") }}>
      <div className="flex flex-col gap-4" data-testid="integrations-tab">
        <h1 className="sr-only">{t("title")}</h1>
        <Card className="gap-3 p-4">
          <div className="flex flex-col gap-1">
            <CardLabel>{t("label")}</CardLabel>
            <h2 className="text-base font-semibold">{t("heading", { count: rows.length })}</h2>
            <p className="text-[13px] text-muted-foreground">{t("lead")}</p>
          </div>
          <ul className="flex flex-col">
            {rows.map((row) => {
              const status = integrationStatus(row, setNames);
              return (
                <li
                  key={row.id}
                  data-testid={`integration-${row.id}`}
                  className="grid grid-cols-[minmax(0,1fr)] gap-2 border-t border-border py-3 first:border-t-0 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1.6fr)_auto] lg:gap-4"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-[14px] font-semibold">{t(`items.${row.id}.name`)}</span>
                    <span className="text-[12.5px] text-muted-foreground">
                      {t(`items.${row.id}.purpose`)}
                    </span>
                    <span className="text-[12.5px] text-ink-soft">
                      {t(`items.${row.id}.note`)} {t("task", { task: row.task })}
                    </span>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-[11px] font-semibold tracking-[0.04em] text-muted-foreground uppercase">
                      {t("envLabel")}
                    </span>
                    <ul className="flex flex-wrap gap-1.5" aria-label={t("envLabel")}>
                      {row.envVars.map((env) => (
                        <li
                          key={env.name}
                          className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-1.5 py-0.5"
                        >
                          <code className="font-mono text-[12px] break-all">{env.name}</code>
                          {env.secret && (
                            <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">
                              {t("secret")}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="lg:text-right">
                    <span
                      className={cn(
                        "inline-block rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold whitespace-nowrap",
                        statusTone[status],
                      )}
                      data-testid={`integration-${row.id}-status`}
                    >
                      {t(`status.${status}`)}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
        <Card className="gap-2 p-4" data-testid="integrations-how">
          <h2 className="text-base font-semibold">{t("how.title")}</h2>
          <ol className="flex list-decimal flex-col gap-1 pl-5 text-[13px]">
            <li>{t("how.step1")}</li>
            <li>{t("how.step2")}</li>
            <li>{t("how.step3")}</li>
          </ol>
          <p className="text-[12.5px] text-muted-foreground">
            {t("how.aiNote")}{" "}
            <Link href="/settings/ai" className="font-semibold text-primary hover:underline">
              {t("how.openAi")}
            </Link>
          </p>
        </Card>
      </div>
    </ScreenState>
  );
}
