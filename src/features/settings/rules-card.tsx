"use client";

import { useTranslations } from "next-intl";
import { StatusChip } from "@/components/blocks/status-chip";
import { Card } from "@/components/ui/card";
import {
  dailyTimes,
  deliveries,
  notificationTime,
  weeklySlots,
  type Delivery,
  type NotificationRule,
} from "@/demo/settings";
import type { Role } from "@/demo/types";
import { cn } from "@/lib/utils";
import { quietHoursDelay, updateRule } from "./logic";

const selectClass = "min-h-11 rounded-md border border-input bg-card px-2.5 text-[13px] text-ink md:min-h-9";

interface Props {
  role: Role;
  rules: readonly NotificationRule[];
  onRules: (rules: readonly NotificationRule[]) => void;
}

/**
 * «Уведомления в Telegram» (mockup Settings, docs/BACKEND.md §16.3): one row
 * per event with on/off, recipients, how often and when. Times are local
 * (São Paulo); non-urgent messages wait out the quiet hours.
 */
export function RulesCard({ role, rules, onRules }: Props) {
  const t = useTranslations("settings.rules");
  const quiet = { from: notificationTime.quietFrom, to: notificationTime.quietTo };
  const change = (
    rule: NotificationRule,
    patch: Partial<Pick<NotificationRule, "enabled" | "delivery" | "at">>,
  ) => onRules(updateRule(role, rules, rule.event, patch));

  return (
    <Card className="gap-0 overflow-hidden py-0" data-testid="notification-rules">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3.5">
        <h2 className="text-[17px] font-bold">{t("title")}</h2>
        <span className="text-[12.5px] text-ink-soft">{t("time", quiet)}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] border-collapse text-[13px]">
          <thead>
            <tr className="text-left text-[11px] tracking-[0.04em] text-muted-foreground uppercase">
              <th scope="col" className="px-4 py-2.5 font-semibold">
                {t("cols.on")}
              </th>
              <th scope="col" className="px-2 py-2.5 font-semibold">
                {t("cols.event")}
              </th>
              <th scope="col" className="px-2 py-2.5 font-semibold">
                {t("cols.to")}
              </th>
              <th scope="col" className="px-2 py-2.5 font-semibold">
                {t("cols.often")}
              </th>
              <th scope="col" className="px-2 py-2.5 font-semibold">
                {t("cols.when")}
              </th>
              <th scope="col" className="py-2.5 pr-4 pl-2 font-semibold">
                <span className="sr-only">{t("cols.urgent")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rules.map((rule, i) => {
              const event = t(`events.${rule.event}`);
              const waitsUntil =
                rule.delivery === "daily" && rule.at ? quietHoursDelay(rule.at, rule.urgent, quiet) : null;
              return (
                <tr
                  key={rule.event}
                  className={cn(
                    "border-t border-border",
                    i % 2 === 1 && "bg-[#FAFBFC]",
                    !rule.enabled && "text-ink-soft",
                  )}
                >
                  <td className="px-4 py-1.5">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={(e) => change(rule, { enabled: e.target.checked })}
                      aria-label={event}
                      className="size-[18px] align-middle"
                    />
                  </td>
                  <th scope="row" className="px-2 py-1.5 text-left font-medium">
                    {event}
                  </th>
                  <td className="px-2 py-1.5 text-ink-soft">{t(`recipients.${rule.recipients}`)}</td>
                  <td className="px-2 py-1.5">
                    <select
                      aria-label={t("oftenFor", { event })}
                      value={rule.delivery}
                      onChange={(e) => change(rule, { delivery: e.target.value as Delivery })}
                      className={selectClass}
                    >
                      {deliveries.map((d) => (
                        <option key={d} value={d}>
                          {t(`deliveries.${d}`)}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-2 py-1.5">
                    {rule.delivery === "daily" || rule.delivery === "weekly" ? (
                      <span className="flex flex-col gap-0.5">
                        <select
                          aria-label={t("whenFor", { event })}
                          value={rule.at ?? ""}
                          onChange={(e) => change(rule, { at: e.target.value })}
                          className={selectClass}
                        >
                          {rule.delivery === "daily"
                            ? dailyTimes.map((time) => (
                                <option key={time} value={time}>
                                  {time}
                                </option>
                              ))
                            : weeklySlots.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {t(`slots.${s.id}`)}
                                </option>
                              ))}
                        </select>
                        {waitsUntil && (
                          <span className="text-xs text-[#8A5200]">
                            {t("quietWait", { time: waitsUntil })}
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="py-1.5 pr-4 pl-2">
                    {rule.urgent && <StatusChip tone="red">{t("urgent")}</StatusChip>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="border-t border-border px-4 py-2.5 text-xs text-muted-foreground">{t("footnote")}</p>
    </Card>
  );
}
