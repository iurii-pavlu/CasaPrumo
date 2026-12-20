"use client";

import { useTranslations } from "next-intl";
import { StatusChip } from "@/components/blocks/status-chip";
import { Card } from "@/components/ui/card";
import { dailyTimes, deliveries, weeklySlots, type Delivery, type NotificationRule } from "@/demo/settings";
import { cn } from "@/lib/utils";
import { quietHoursDelay } from "./logic";

const selectClass = "min-h-11 rounded-md border border-input bg-card px-2.5 text-[13px] text-ink md:min-h-9";

export type RuleChange = Partial<Pick<NotificationRule, "enabled" | "delivery" | "at">>;
export interface QuietHours {
  from: string;
  to: string;
}

/** Quiet hours start and end on a full hour. */
const quietOptions = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);

interface Props {
  rules: readonly NotificationRule[];
  quiet: QuietHours;
  onChange: (rule: NotificationRule, patch: RuleChange) => void;
  onQuiet: (quiet: QuietHours) => void;
  /** With the database: changes are saved and journalled (B-32b). */
  onServer?: boolean;
  /** A save is under way: the controls wait. */
  busy?: boolean;
}

/**
 * «Уведомления в Telegram» (mockup Settings, docs/BACKEND.md §16.3): one row
 * per event with on/off, recipients, how often and when. Times are local
 * (São Paulo); non-urgent messages wait out the quiet hours.
 */
export function RulesCard({ rules, quiet, onChange, onQuiet, onServer = false, busy = false }: Props) {
  const t = useTranslations("settings.rules");
  const change = onChange;

  return (
    <Card className="gap-0 overflow-hidden py-0" data-testid="notification-rules">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3.5">
        <h2 className="text-[17px] font-bold">{t("title")}</h2>
        <span className="text-[12.5px] text-ink-soft">{t("time", { from: quiet.from, to: quiet.to })}</span>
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
                      disabled={busy}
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
                      disabled={busy}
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
                          disabled={busy}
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
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2.5">
        <span className="flex flex-wrap items-center gap-2 text-[13px]">
          <label className="flex items-center gap-2">
            {t("quietFrom")}
            <select
              aria-label={t("quietFromLabel")}
              value={quiet.from}
              disabled={busy}
              onChange={(e) => onQuiet({ ...quiet, from: e.target.value })}
              className={selectClass}
            >
              {quietOptions.map((time) => (
                <option key={time} value={time} disabled={time === quiet.to}>
                  {time}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            {t("quietTo")}
            <select
              aria-label={t("quietToLabel")}
              value={quiet.to}
              disabled={busy}
              onChange={(e) => onQuiet({ ...quiet, to: e.target.value })}
              className={selectClass}
            >
              {quietOptions.map((time) => (
                <option key={time} value={time} disabled={time === quiet.from}>
                  {time}
                </option>
              ))}
            </select>
          </label>
        </span>
        <span className="text-xs text-muted-foreground">{t(onServer ? "footnoteServer" : "footnote")}</span>
      </div>
    </Card>
  );
}
