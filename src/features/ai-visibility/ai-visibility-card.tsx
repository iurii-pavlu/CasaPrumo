"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Check, X } from "lucide-react";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { useCanEdit } from "@/components/shell/module-access";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { MIN_N, pct } from "@/features/metrics/logic";
import { ConfirmDialog } from "@/features/settings/confirm-dialog";
import { readinessRows, roundTotals, type AiReadinessItem, type AiVisibilityData } from "@/lib/ai-visibility";
import { formatDate, localDateOf } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { removeCheckAction, setReadinessAction, type AiActionResult } from "./actions";
import { CheckSheet } from "./check-sheet";
import { screenshotPath } from "./check-upload";

const dayMonth = (instant: string) => formatDate(localDateOf(instant)).slice(0, 5);

/**
 * «Видимость в ИИ» on Metrics (S-17, C-21): how often assistants name Casa Prumo in the newest
 * month's phone checks, whom they name instead, and what makes them recommend us. Whoever may edit
 * Marketing records a check; the owner marks the checklist.
 */
export function AiVisibilityCard({ data }: { data: AiVisibilityData }) {
  const t = useTranslations("aiVisibility");
  const router = useRouter();
  const canRecord = useCanEdit("marketing");
  const isOwner = useCanEdit("settings");
  const [drawer, setDrawer] = useState<"competitors" | "plan" | "answers" | null>(null);
  const [recording, setRecording] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const { round, previous, readiness } = data;
  const total = round && roundTotals(round);
  const rows = readinessRows(readiness);
  const { reviews } = readiness;

  const run = (action: () => Promise<AiActionResult>, done?: string) =>
    start(async () => {
      const { status } = await action();
      if (status !== "ok") toast.error(t(`status.${status}`));
      else {
        if (done) toast(done);
        router.refresh();
      }
    });

  const stateOf = (row: (typeof rows)[number]) => {
    if (row.id === "reviews")
      return reviews.target === null ? t("noTarget") : t("counts", { n: reviews.count, d: reviews.target });
    return row.done ? t("doneOn", { date: formatDate(row.done).slice(0, 5) }) : t("notDone");
  };

  return (
    <Card className="grid gap-5 p-5 md:grid-cols-3" data-testid="ai-visibility">
      <div className="flex flex-col gap-1.5">
        <CardLabel>{round ? t("title", { date: dayMonth(round.lastCheckedAt) }) : t("titleEmpty")}</CardLabel>
        {total ? (
          <>
            <div className="flex items-baseline gap-2">
              <span
                className={cn("text-4xl font-bold", total.answers < MIN_N && "text-muted-foreground")}
                data-testid="ai-rate"
              >
                {pct(total.mentions, total.answers)}%
              </span>
              <span className="text-sm text-muted-foreground">
                {t("answers", { n: total.mentions, d: total.answers })}
              </span>
            </div>
            {total.answers < MIN_N && (
              <p className="text-xs text-muted-foreground">{t("fewData", { min: MIN_N })}</p>
            )}
            {previous && (
              <p className="text-sm" data-testid="ai-previous">
                {t("previous", {
                  date: dayMonth(previous.lastCheckedAt),
                  n: previous.mentions,
                  d: previous.answers,
                })}
              </p>
            )}
            <p className="text-xs text-muted-foreground">{t("trendNote")}</p>
          </>
        ) : (
          <p className="text-sm">{t("empty")}</p>
        )}
        {canRecord && data.prompts.length > 0 && (
          <Button
            className="mt-1 min-h-11 self-start md:min-h-9"
            onClick={() => setRecording(true)}
            data-testid="ai-record"
          >
            {t("record")}
          </Button>
        )}
        {isOwner && (
          <Link href="/settings/marketing" className="text-sm font-semibold text-primary">
            {data.prompts.length > 0 ? t("editPrompts") : t("addPrompts")}
          </Link>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <CardLabel>{t("mentionedBy")}</CardLabel>
        {round ? (
          <>
            {round.engines.map((e) => (
              <div
                key={e.engine}
                className="grid grid-cols-[6rem_minmax(0,1fr)_4rem] items-center gap-2 text-sm"
              >
                <span>{t(`check.engines.${e.engine}`)}</span>
                <span className="h-2 rounded-full bg-[#EEF1F4]">
                  <span
                    className="block h-2 rounded-full bg-primary"
                    style={{
                      width: e.answers > 0 ? `${Math.max((e.mentions / e.answers) * 100, 1.5)}%` : 0,
                    }}
                  />
                </span>
                <b className="text-right tabular-nums">
                  {e.answers > 0 ? t("counts", { n: e.mentions, d: e.answers }) : "—"}
                </b>
              </div>
            ))}
            {round.competitors.length > 0 && (
              <p className="pt-1 text-[13px] text-ink-soft">
                {t("competitors", { count: round.competitors.length })}{" "}
                <button
                  type="button"
                  className="font-semibold text-primary"
                  onClick={() => setDrawer("competitors")}
                >
                  {t("list")}
                </button>
              </p>
            )}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{t("noFigures")}</p>
        )}
      </div>

      <div className="flex flex-col gap-1">
        <CardLabel>{t("readinessTitle")}</CardLabel>
        <ul data-testid="ai-readiness">
          {rows.map((row) => {
            const mark = (
              <>
                {row.done ? (
                  <Check className="size-4 shrink-0 text-success" aria-hidden="true" />
                ) : (
                  <X className="size-4 shrink-0 text-destructive" aria-hidden="true" />
                )}
                <span className="flex-1">{t(`readiness.${row.id}.label`)}</span>
                <span className="text-xs text-muted-foreground">{stateOf(row)}</span>
              </>
            );
            const line = "flex min-h-11 w-full items-center gap-2 text-left text-sm md:min-h-9";
            return (
              <li key={row.id} className="border-b border-border">
                {isOwner && row.id !== "reviews" ? (
                  <button
                    type="button"
                    className={cn(line, "hover:bg-surface disabled:opacity-60")}
                    aria-pressed={row.done !== null}
                    disabled={pending}
                    onClick={() =>
                      run(() => setReadinessAction(row.id as AiReadinessItem, row.done === null))
                    }
                  >
                    {mark}
                  </button>
                ) : (
                  <div className={line}>{mark}</div>
                )}
              </li>
            );
          })}
        </ul>
        {isOwner && <p className="text-xs text-muted-foreground">{t("readinessHint")}</p>}
        <div className="flex flex-wrap gap-2 pt-2">
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 md:min-h-8"
            onClick={() => setDrawer("plan")}
          >
            {t("plan")}
          </Button>
          {round && (
            <Button
              variant="outline"
              size="sm"
              className="min-h-11 md:min-h-8"
              onClick={() => setDrawer("answers")}
            >
              {t("sampleAnswers")}
            </Button>
          )}
        </div>
      </div>

      {recording && <CheckSheet data={data} onClose={() => setRecording(false)} />}

      <Drawer
        open={drawer !== null}
        onOpenChange={(open) => !open && setDrawer(null)}
        title={drawer ? t(`drawer.${drawer}`) : ""}
      >
        <div className="flex flex-col gap-3 text-sm" data-testid="ai-drawer">
          {drawer === "competitors" &&
            round?.competitors.map((c) => (
              <div key={c.name} className="flex justify-between gap-3 border-b border-border pb-2">
                <span className="min-w-0 break-words">{c.name}</span>
                <span className="shrink-0 text-muted-foreground">{t("mentions", { count: c.mentions })}</span>
              </div>
            ))}
          {drawer === "plan" &&
            (rows.every((r) => r.done) ? (
              <p>{t("planDone")}</p>
            ) : (
              rows
                .filter((r) => !r.done)
                .map((r, i) => (
                  <div key={r.id} className="flex gap-2 border-b border-border pb-2">
                    <b className="tabular-nums">{i + 1}.</b>
                    <span>{t(`readiness.${r.id}.step`)}</span>
                  </div>
                ))
            ))}
          {drawer === "answers" &&
            round?.answers.map((a) => (
              <article
                key={a.id}
                className="flex flex-col gap-1.5 rounded-xl bg-surface p-3"
                data-testid="ai-answer"
              >
                <div className="flex items-center justify-between gap-2">
                  <CardLabel>
                    {t(`check.engines.${a.engine}`)} · {dayMonth(a.checkedAt)}
                  </CardLabel>
                  <Badge variant={a.mentioned ? "success" : "neutral"}>
                    {!a.mentioned
                      ? t("notNamed")
                      : a.position === null
                        ? t("named")
                        : t("namedAt", { position: a.position })}
                  </Badge>
                </div>
                <b className="break-words">{a.question}</b>
                {a.excerpt && <p className="break-words text-ink-soft">{a.excerpt}</p>}
                {a.competitors.length > 0 && (
                  <p className="text-xs break-words text-muted-foreground">
                    {t("insteadOfUs", { names: a.competitors.join(", ") })}
                  </p>
                )}
                {(a.hasScreenshot || (canRecord && data.onServer)) && (
                  <div className="flex flex-wrap items-center gap-4">
                    {a.hasScreenshot && (
                      <a
                        href={screenshotPath(a.id)}
                        target="_blank"
                        rel="noopener"
                        className="py-2 font-semibold text-primary"
                      >
                        {t("openScreenshot")}
                      </a>
                    )}
                    {canRecord && data.onServer && (
                      <button
                        type="button"
                        className="py-2 font-semibold text-destructive"
                        disabled={pending}
                        onClick={() => setRemoving(a.id)}
                      >
                        {t("remove")}
                      </button>
                    )}
                  </div>
                )}
              </article>
            ))}
          {drawer !== "plan" && !data.onServer && (
            <p className="text-xs text-muted-foreground">{t("demoNote")}</p>
          )}
        </div>
      </Drawer>

      <ConfirmDialog
        open={removing !== null}
        title={t("removeTitle")}
        body={t("removeBody")}
        confirmLabel={t("remove")}
        cancelLabel={t("cancel")}
        destructive
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          const checkId = removing;
          setRemoving(null);
          if (checkId) run(() => removeCheckAction(checkId), t("removed"));
        }}
      />
    </Card>
  );
}
