"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { company } from "@/demo/company";
import type { ScheduledJob } from "@/demo/jobs";
import { formatDayParts } from "@/lib/dates";
import { freeSlots, slotOf, weekDays } from "./logic";
import { useInstallers } from "./jobs-context";

/** "Ср 09/12, 14:00" */
export function useWhen(): (date: string, time: string) => string {
  const locale = useLocale();
  return (date, time) => {
    const { weekday, date: d } = formatDayParts(date, locale);
    return `${weekday} ${d}, ${time}`;
  };
}

interface RescheduleProps {
  job: ScheduledJob | null;
  jobs: readonly ScheduledJob[];
  onClose: () => void;
  onConfirm: (date: string, time: string) => void;
  /**
   * With the database: the São Paulo day of today, so the free slots are the
   * next seven real days (B1b). The demo keeps its fixed week.
   */
  today?: string;
}

/** Move a job into a free slot of the same installer this week. */
export function RescheduleDialog({ job, jobs, onClose, onConfirm, today }: RescheduleProps) {
  const t = useTranslations("jobs.rescheduleDialog");
  const when = useWhen();
  const [choice, setChoice] = useState<string | null>(null);
  const slots = job
    ? today
      ? freeSlots(jobs, job.installerId, today, weekDays(today, 7)).filter(
          (s) => !(s.date === job.date && s.time === job.time),
        )
      : freeSlots(jobs, job.installerId, company.today)
    : [];
  const close = () => {
    setChoice(null);
    onClose();
  };
  return (
    <Dialog open={job !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("title", { number: job?.orderNumber ?? "" })}</DialogTitle>
          <DialogDescription>{t("body")}</DialogDescription>
        </DialogHeader>
        {slots.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("none")}</p>
        ) : (
          <fieldset className="flex max-h-72 flex-col gap-1 overflow-y-auto">
            <legend className="sr-only">{t("legend")}</legend>
            {slots.map((s) => {
              const value = `${s.date}|${s.time}`;
              return (
                <label
                  key={value}
                  className="flex min-h-11 items-center gap-2.5 rounded-md px-2 hover:bg-surface"
                >
                  <input
                    type="radio"
                    name="slot"
                    value={value}
                    checked={choice === value}
                    onChange={() => setChoice(value)}
                    className="size-4 accent-primary"
                  />
                  {when(s.date, s.time)}
                </label>
              );
            })}
          </fieldset>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {t("cancel")}
          </Button>
          <Button
            disabled={choice === null}
            onClick={() => {
              if (!choice) return;
              const [date, time] = choice.split("|");
              onConfirm(date, time);
              setChoice(null);
            }}
          >
            {t("confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface ReassignProps {
  job: ScheduledJob | null;
  jobs: readonly ScheduledJob[];
  onClose: () => void;
  onConfirm: (installerId: string) => void;
}

/** Give a job to another installer who is free in that slot. */
export function ReassignDialog({ job, jobs, onClose, onConfirm }: ReassignProps) {
  const t = useTranslations("jobs.reassignDialog");
  const locale = useLocale();
  const installers = useInstallers();
  const [choice, setChoice] = useState<string | null>(null);
  const close = () => {
    setChoice(null);
    onClose();
  };
  const busy = (installerId: string) =>
    !!job &&
    installerId !== job.installerId &&
    jobs.some(
      (j) =>
        j.id !== job.id &&
        j.installerId === installerId &&
        j.date === job.date &&
        slotOf(j.time) === slotOf(job.time),
    );
  const selected = choice ?? job?.installerId ?? null;
  return (
    <Dialog open={job !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("title", { number: job?.orderNumber ?? "" })}</DialogTitle>
          <DialogDescription>{t("body")}</DialogDescription>
        </DialogHeader>
        <fieldset className="flex flex-col gap-1">
          <legend className="sr-only">{t("legend")}</legend>
          {installers.map((p) => (
            <label key={p.id} className="flex min-h-11 items-center gap-2.5 rounded-md px-2 hover:bg-surface">
              <input
                type="radio"
                name="installer"
                value={p.id}
                checked={selected === p.id}
                disabled={busy(p.id)}
                onChange={() => setChoice(p.id)}
                className="size-4 accent-primary"
              />
              {p.displayName[locale]}
              {busy(p.id) && <span className="text-xs text-muted-foreground">· {t("busy")}</span>}
            </label>
          ))}
        </fieldset>
        {installers.length < 2 && <p className="text-sm text-muted-foreground">{t("onlyOne")}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {t("cancel")}
          </Button>
          <Button
            disabled={!job || selected === null || selected === job.installerId}
            onClick={() => {
              if (selected) onConfirm(selected);
              setChoice(null);
            }}
          >
            {t("confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
