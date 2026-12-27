"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { ThresholdId } from "@/demo/metrics";
import { formatDayParts } from "@/lib/dates";
import type { MetricsData } from "./data";
import { How, type HowMetric } from "./how-counted";
import { AlertsCard } from "./main-blocks";
import { useMetricsData } from "./metrics-context";

type Threshold = MetricsData["thresholds"][number];

/** The metric each limit watches; the Pix wait is a time, not a metric of the registry. */
const howThreshold: Partial<Record<ThresholdId, HowMetric>> = {
  cacMeta: "cac",
  omtmAlert: "lead_to_agreed_quote",
  firstReply: "first_reply_minutes",
  botToWhatsapp: "bot_completion_rate",
};

/** «Тревоги и пороги»: open alerts, the owner's thresholds (editable here, local in Phase A) and history. */
export function AlertsTab({ onCreateExperiment }: { onCreateExperiment: () => void }) {
  const t = useTranslations("metrics.thresholds");
  const { thresholds: seedThresholds, closedAlerts } = useMetricsData();
  const locale = useLocale();
  const [values, setValues] = useState<Record<ThresholdId, number>>(
    () => Object.fromEntries(seedThresholds.map((th) => [th.id, th.value])) as Record<ThresholdId, number>,
  );
  const [editing, setEditing] = useState<Threshold | null>(null);
  const [draft, setDraft] = useState("");

  const format = (th: Threshold, value: number) => t(`unit.${th.unit}`, { value });
  const parsed = Number(draft.replace(",", "."));
  const valid = draft.trim() !== "" && Number.isFinite(parsed) && parsed > 0;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_420px]">
      <div className="flex flex-col gap-4">
        <Card className="gap-0 p-4" data-testid="thresholds">
          <CardLabel className="pb-2">{t("title")}</CardLabel>
          {seedThresholds.map((th) => {
            const how = howThreshold[th.id];
            return (
              <div
                key={th.id}
                className="flex items-center justify-between gap-3 border-t border-border py-2.5"
              >
                <div className="flex flex-col">
                  <span className="flex items-center gap-2 text-sm">
                    {t(`items.${th.id}`)}
                    {how && <How of={how} place="threshold" />}
                  </span>
                  <span className="text-xs text-muted-foreground">{t("sentTo")}</span>
                </div>
                <div className="flex items-center gap-2">
                  <b className="text-sm tabular-nums" data-testid={`threshold-${th.id}`}>
                    {format(th, values[th.id])}
                  </b>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setEditing(th);
                      setDraft(String(values[th.id]));
                    }}
                    aria-label={t("editAria", { name: t(`items.${th.id}`) })}
                  >
                    {t("edit")}
                  </Button>
                </div>
              </div>
            );
          })}
        </Card>
        <Card className="gap-0 p-4">
          <CardLabel className="pb-2">{t("history")}</CardLabel>
          {closedAlerts.map((a) => (
            <div key={a.title[locale]} className="flex flex-col border-t border-border py-2.5 text-sm">
              <span>
                <span className="text-muted-foreground">{formatDayParts(a.date, locale).date} · </span>
                {a.title[locale]}
              </span>
              <span className="text-xs text-muted-foreground">{a.resolution[locale]}</span>
            </div>
          ))}
        </Card>
      </div>
      <AlertsCard onCreateExperiment={onCreateExperiment} />

      <Drawer
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        title={editing ? t(`items.${editing.id}`) : ""}
        description={t("editHint")}
      >
        {editing && (
          <form
            className="flex flex-col gap-3 px-4 pb-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!valid) return;
              setValues((prev) => ({ ...prev, [editing.id]: parsed }));
              toast(t("saved", { name: t(`items.${editing.id}`), value: format(editing, parsed) }));
              setEditing(null);
            }}
          >
            <label className="flex flex-col gap-1 text-sm">
              {t(`unitLabel.${editing.unit}`)}
              <input
                inputMode="decimal"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                aria-invalid={!valid}
                className="min-h-11 rounded-lg border border-border-strong px-3 text-base"
              />
            </label>
            {!valid && <span className="text-xs text-destructive">{t("invalid")}</span>}
            <Button type="submit" size="touch" disabled={!valid}>
              {t("save")}
            </Button>
          </form>
        )}
      </Drawer>
    </div>
  );
}
