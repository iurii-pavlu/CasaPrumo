"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, Circle, LoaderCircle, X } from "lucide-react";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useDemoRole } from "@/components/shell/demo-role";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { walLag, localDate, localTime } from "@/features/backups/logic";
import { backupRunsFor } from "@/features/reports/journal-access";
import { company, people } from "@/demo/company";
import {
  nightRebootAt,
  rebootDowntimeMinutes,
  rollbackMinutes,
  serverState,
  type HistoryEntry,
  type ServerState,
  type StepRun,
} from "@/demo/server";
import type { Locale } from "@/i18n/config";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "./confirm-dialog";
import type { ServerHealthLive, ServerHealthPoint } from "./server-health-data";
import type { ServerUpdatesLive } from "./server-updates-data";
import { UpdatesPanel } from "./server-updates-live";
import {
  advanceInstall,
  beginInstall,
  cancelNightReboot,
  checkForUpdates,
  expectedInstallMinutes,
  healthTiles,
  isUpdating,
  liveHealth,
  releaseOf,
  rollbackToPrevious,
  runMinutes,
  scheduleReboot,
  uptimeDays,
  uptimeDaysOf,
  type HealthTile,
  type Tone,
} from "./server-logic";

/** Pace of the simulated install: one step per tick. */
const STEP_MS = 700;

type Pending = "install" | "rollback" | "rebootNow" | null;

const dayMonth = (instant: string) => formatDate(localDate(instant)).slice(0, 5);

const meterTone: Record<Tone, string> = {
  normal: "bg-primary",
  good: "bg-success",
  warn: "bg-[#C98A12]",
  bad: "bg-destructive",
};

function StepIcon({ status }: { status: StepRun["status"] }) {
  if (status === "done")
    return <Check aria-hidden className="size-4 shrink-0 text-success" strokeWidth={2.4} />;
  if (status === "failed")
    return <X aria-hidden className="size-4 shrink-0 text-destructive" strokeWidth={2.4} />;
  if (status === "running")
    return <LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin text-primary" />;
  return <Circle aria-hidden className="size-4 shrink-0 text-muted-foreground" />;
}

function Meter({ tile, label, value, sub }: { tile: HealthTile; label: string; value: string; sub: string }) {
  return (
    <Card className="gap-1.5 px-4 py-3.5" data-testid={`health-${tile.id}`} data-tone={tile.tone}>
      <CardLabel>{label}</CardLabel>
      <span className="text-xl font-bold tabular-nums">{value}</span>
      <div className="h-2 rounded bg-[#E6EAEE]" role="presentation">
        <div className={cn("h-2 rounded", meterTone[tile.tone])} style={{ width: `${tile.percent}%` }} />
      </div>
      <span className="text-[12.5px] text-ink-soft">{sub}</span>
    </Card>
  );
}

/**
 * Settings → «Сервер и обновления» (S-24, mockup Server, docs/BACKEND.md
 * §18–19): reboot banner, panel version with release notes, the steps of the
 * last update, server health, services and update history. «Установить»
 * plays the five steps; add `?update=fail` to see the automatic rollback.
 * Nothing runs on a server in the prototype.
 */
export function ServerTab({
  live = null,
  updates = null,
}: {
  live?: ServerHealthLive | null;
  /** B-43b-2: the updater agent's state from the database; null in the demo. */
  updates?: ServerUpdatesLive | null;
}) {
  const t = useTranslations("server");
  const locale = useLocale() as Locale;
  const [role] = useDemoRole();
  const failHealth = useSearchParams().get("update") === "fail";
  const [state, setState] = useState<ServerState>(serverState);
  const [pending, setPending] = useState<Pending>(null);
  const now = company.now;

  const running = isUpdating(state);
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => {
      const next = advanceInstall(state, now, !failHealth);
      setState(next);
      if (next.lastRun.outcome === "ok") toast(t("install.doneToast", { version: next.installed }));
      if (next.lastRun.outcome === "rolledBack") toast(t("install.failedToast", { version: next.installed }));
    }, STEP_MS);
    return () => clearTimeout(timer);
  }, [running, state, now, failHealth, t]);

  const number = (value: number, digits: number) =>
    new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(
      value,
    );

  const installed = releaseOf(state.installed);
  const available = state.available ? releaseOf(state.available) : undefined;
  const run = state.lastRun;
  // B-44b: with the database the meters show what the server recorded; without numbers, "no data".
  const liveNumbers = live ? liveHealth(live.now) : null;
  const h = liveNumbers ?? state.health;
  const noData = live !== null && liveNumbers === null;
  const tiles = healthTiles(h);
  const tile = (id: HealthTile["id"]) => tiles.find((x) => x.id === id)!;
  const lag = walLag(backupRunsFor(role), now);
  const personName = (id: string) => people.find((p) => p.id === id)?.displayName[locale] ?? id;

  const check = () => {
    const next = checkForUpdates(role, state, now);
    setState(next);
    toast(
      next.available
        ? t("version.checkedNew", { version: next.available })
        : t("version.checkedNone", { version: next.installed }),
    );
  };

  const confirm = () => {
    const action = pending;
    setPending(null);
    if (action === "install") setState(beginInstall(role, state, now));
    if (action === "rollback") {
      const next = rollbackToPrevious(role, state, now);
      setState(next);
      toast(t("rollback.doneToast", { version: next.installed }));
    }
    if (action === "rebootNow") {
      setState(scheduleReboot(role, state, "now", now));
      toast(t("reboot.doneToast"));
    }
  };

  const historyVersion = (e: HistoryEntry) =>
    e.kind === "install"
      ? e.version
      : e.kind === "rollback"
        ? t("history.rollbackTo", { version: e.version })
        : t("history.rebootRow");

  const stepDuration = (s: StepRun) =>
    s.seconds === undefined
      ? t(`run.status.${s.status}`)
      : s.seconds >= 60
        ? t("run.minutes", { n: Math.round(s.seconds / 60) })
        : t("run.seconds", { n: s.seconds });

  const dialog =
    pending === "install" && available
      ? {
          title: t("install.confirmTitle", { version: available.version }),
          body: t("install.confirmBody", { minutes: expectedInstallMinutes(), from: state.installed }),
          note: t("install.password"),
          confirmLabel: t("install.confirm"),
          destructive: false,
        }
      : pending === "rollback" && state.previous
        ? {
            title: t("rollback.confirmTitle", { version: state.previous }),
            body: t("rollback.confirmBody", { version: state.previous, minutes: rollbackMinutes }),
            confirmLabel: t("rollback.confirm", { version: state.previous }),
            destructive: true,
          }
        : pending === "rebootNow"
          ? {
              title: t("reboot.confirmTitle"),
              body: t("reboot.confirmBody", { minutes: rebootDowntimeMinutes, time: nightRebootAt }),
              confirmLabel: t("reboot.confirm"),
              destructive: true,
            }
          : null;

  return (
    <ScreenState
      skeleton={
        <div className="flex flex-col gap-4">
          <SkeletonBlock className="h-64" />
          <SkeletonBlock className="h-28" />
          <SkeletonBlock className="h-72" />
        </div>
      }
      empty={{ text: t("demo") }}
    >
      <div className="flex flex-col gap-4" data-testid="server-tab">
        {updates && (
          <UpdatesPanel
            updates={updates}
            serverMeta={{
              header: t("services.meta", {
                days: uptimeDaysOf(live?.now?.uptimeSeconds ?? null) ?? 0,
                incidents: live?.incidents30d ?? 0,
              }),
              details: live?.now
                ? [
                    t("services.details.db", {
                      size: number((live.now.dbSizeMiB ?? 0) / 1024, 1),
                      lag: live.now.walLagMinutes ?? "—",
                    }),
                    t("services.details.worker", { count: live.now.queue ?? 0 }),
                  ].join(" · ")
                : null,
            }}
          />
        )}
        {!updates && state.reboot.required && (
          <div
            className="flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-xl border border-[#E5B867] bg-[#FFF4E0] px-4 py-3 text-[13.5px] text-[#5C3B00]"
            data-testid="reboot-banner"
            role="status"
          >
            <b className="font-bold">{t("reboot.title")}</b>
            <span className="flex-[1_1_300px]">
              {state.reboot.scheduledFor
                ? t("reboot.scheduled", { time: state.reboot.scheduledFor, minutes: rebootDowntimeMinutes })
                : t("reboot.body", { minutes: rebootDowntimeMinutes })}
            </span>
            {state.reboot.scheduledFor ? (
              <Button
                variant="outline"
                className="min-h-11 bg-white"
                onClick={() => {
                  setState(cancelNightReboot(role, state));
                  toast(t("reboot.cancelledToast"));
                }}
              >
                {t("reboot.cancel")}
              </Button>
            ) : (
              <span className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  className="min-h-11 bg-white"
                  onClick={() => {
                    setState(scheduleReboot(role, state, "night", now));
                    toast(t("reboot.scheduledToast", { time: nightRebootAt }));
                  }}
                >
                  {t("reboot.night", { time: nightRebootAt })}
                </Button>
                <Button
                  variant="outline"
                  className="min-h-11 bg-white"
                  disabled={running}
                  onClick={() => setPending("rebootNow")}
                >
                  {t("reboot.now")}
                </Button>
              </span>
            )}
          </div>
        )}

        {!updates && (
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(340px,1fr)]">
            <Card className="gap-3 p-4 text-[13.5px]" data-testid="version-card">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex flex-col">
                  <CardLabel>{t("version.label")}</CardLabel>
                  <h1 className="mt-1 text-[22px] font-bold">
                    {t("version.installed", { version: state.installed })}
                  </h1>
                  <span className="text-muted-foreground">
                    {t("version.meta", { date: installed ? formatDate(installed.releasedOn) : "—" })}
                  </span>
                </div>
                <span
                  className={cn(
                    "rounded-full px-2.5 py-1 text-xs font-bold",
                    available ? "bg-[#E6F4EC] text-[#14532D]" : "bg-surface text-ink-soft",
                  )}
                  data-testid="version-badge"
                >
                  {available
                    ? t("version.available", {
                        version: available.version,
                        date: formatDate(available.releasedOn).slice(0, 5),
                      })
                    : t("version.latest")}
                </span>
              </div>
              {available && (
                <div
                  className="flex flex-col gap-1.5 rounded-lg bg-[#F4F6F8] px-3.5 py-3"
                  data-testid="release-notes"
                >
                  <b className="font-semibold">{t("version.notesTitle", { version: available.version })}</b>
                  <ul className="flex flex-col gap-1">
                    {available.notes.map((note) => (
                      <li key={note.ru}>• {note[locale]}</li>
                    ))}
                  </ul>
                  <span className="text-[12.5px] text-muted-foreground">
                    {t("version.notesMeta", {
                      migrations: available.migrations,
                      reboot: available.requiresReboot ? "yes" : "no",
                    })}
                  </span>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" className="min-h-11" onClick={check} disabled={running}>
                  {t("version.check")}
                </Button>
                {available && (
                  <Button className="min-h-11" onClick={() => setPending("install")} disabled={running}>
                    {t("version.install", { version: available.version })}
                  </Button>
                )}
                <Button
                  variant="outline"
                  className="min-h-11"
                  onClick={() => setPending("rollback")}
                  disabled={running || !state.previous}
                >
                  {t("version.rollback")}
                </Button>
              </div>
              <span className="text-[12.5px] text-ink-soft">{t("version.footnote")}</span>
              <span className="text-[12.5px] text-ink-soft" data-testid="last-check">
                {t("version.lastCheck", {
                  date: dayMonth(state.lastCheckAt),
                  time: localTime(state.lastCheckAt),
                })}
              </span>
            </Card>

            <Card className="gap-2.5 p-4" data-testid="update-run" aria-live="polite">
              <CardLabel>
                {run.outcome === "running"
                  ? t("run.running", { version: run.version })
                  : t("run.last", {
                      version: run.version,
                      date: dayMonth(run.startedAt),
                      time: localTime(run.startedAt),
                    })}
              </CardLabel>
              <ol className="flex flex-col gap-2.5">
                {run.steps.map((s) => (
                  <li
                    key={s.step}
                    className={cn(
                      "flex items-center gap-2.5 text-[13px]",
                      s.status === "pending" && "text-ink-soft",
                    )}
                    data-status={s.status}
                  >
                    <StepIcon status={s.status} />
                    <span className="flex-1">
                      {s.step === "migrate"
                        ? t("run.steps.migrate", { count: run.migrations })
                        : t(`run.steps.${s.step}`)}
                    </span>
                    <span
                      className={cn("text-muted-foreground", s.status === "failed" && "text-destructive")}
                    >
                      {s.status === "failed" ? t("run.status.failed") : stepDuration(s)}
                    </span>
                  </li>
                ))}
              </ol>
              <span
                className={cn(
                  "border-t border-border pt-1.5 text-[13px] font-semibold",
                  run.outcome === "ok" && "text-success",
                  run.outcome === "rolledBack" && "text-destructive",
                  run.outcome === "running" && "text-ink-soft",
                )}
                data-testid="update-outcome"
              >
                {run.outcome === "running"
                  ? t("run.inProgress")
                  : run.outcome === "ok"
                    ? t("run.ok", { minutes: runMinutes(run.steps) })
                    : t("run.rolledBack", { version: run.fromVersion })}
              </span>
            </Card>
          </div>
        )}

        <h2 className="mt-1 text-[17px] font-bold">{t("health.title")}</h2>
        {live && (
          <p className="text-[13px] text-ink-soft" data-testid="server-live" data-stale={live.stale}>
            {live.at === null
              ? t("live.none")
              : live.stale
                ? t("live.stale", { time: `${dayMonth(live.at)} ${localTime(live.at)}` })
                : t("live.at", { time: localTime(live.at) })}
          </p>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="server-health">
          {noData ? (
            (["cpu", "memory", "disk"] as const).map((id) => (
              <Meter
                key={id}
                tile={{ id, percent: 0, tone: "normal" }}
                label={t(`health.${id}`)}
                value={t("health.noData")}
                sub={t("health.noDataSub")}
              />
            ))
          ) : (
            <>
              <Meter
                tile={tile("cpu")}
                label={t("health.cpu")}
                value={`${tile("cpu").percent}%`}
                sub={t("health.cpuSub", { load: number(h.cpuLoad, 2), cores: h.cores })}
              />
              <Meter
                tile={tile("memory")}
                label={t("health.memory")}
                value={t("health.memoryValue", {
                  used: number(h.memoryUsedMiB / 1024, 1),
                  total: number(h.memoryTotalMiB / 1024, 0),
                })}
                sub={t("health.memorySub", { free: number((h.memoryTotalMiB - h.memoryUsedMiB) / 1024, 1) })}
              />
              <Meter
                tile={tile("disk")}
                label={t("health.disk")}
                value={t("health.diskValue", { free: h.diskTotalGb - h.diskUsedGb })}
                sub={t("health.diskSub", { used: h.diskUsedGb, total: h.diskTotalGb })}
              />
            </>
          )}
          {live ? (
            <Meter
              tile={{ id: "latency", percent: 0, tone: "normal" }}
              label={t("health.latency")}
              value={t("health.latencyNone")}
              sub={t("health.latencyNoneSub")}
            />
          ) : (
            <Meter
              tile={tile("latency")}
              label={t("health.latency")}
              value={t("health.latencyValue", { ms: h.p95Ms })}
              sub={t("health.latencySub", { rate: number(h.errorRateBp / 100, 1) })}
            />
          )}
        </div>
        {live && <DayCard live={live} />}

        {!updates && (
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(340px,1fr)]">
            <Card className="gap-0 overflow-hidden py-0" data-testid="server-services">
              <div className="flex flex-wrap justify-between gap-2 border-b border-border px-4 py-3.5">
                <b className="text-[15px] font-bold">{t("services.title")}</b>
                <span className="text-[12.5px] text-ink-soft">
                  {t("services.meta", {
                    days: live
                      ? (uptimeDaysOf(live.now?.uptimeSeconds ?? null) ?? 0)
                      : uptimeDays(state.upSince, now),
                    incidents: live ? live.incidents30d : state.incidents30d,
                  })}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] border-collapse text-[13px]">
                  <thead>
                    <tr className="text-left text-[11px] tracking-[0.04em] text-muted-foreground uppercase">
                      <th scope="col" className="px-4 py-2.5 font-semibold">
                        {t("services.cols.service")}
                      </th>
                      <th scope="col" className="px-2 py-2.5 font-semibold">
                        {t("services.cols.state")}
                      </th>
                      <th scope="col" className="px-2 py-2.5 font-semibold">
                        {t("services.cols.restarts")}
                      </th>
                      <th scope="col" className="py-2.5 pr-4 pl-2 font-semibold">
                        {t("services.cols.details")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.services.map((s, i) => (
                      <tr key={s.id} className={cn("border-t border-border", i % 2 === 1 && "bg-[#FAFBFC]")}>
                        <th scope="row" className="px-4 py-2.5 text-left font-semibold">
                          {t(`services.names.${s.id}`)}
                        </th>
                        <td
                          className={cn(
                            "px-2 py-2.5 font-semibold",
                            s.state === "running" ? "text-success" : "text-destructive",
                          )}
                        >
                          {t(`services.states.${s.state}`)}
                        </td>
                        <td className="px-2 py-2.5 tabular-nums">{s.restarts}</td>
                        <td className="py-2.5 pr-4 pl-2 text-ink-soft">
                          {s.id === "web"
                            ? t("services.details.web", { version: state.installed })
                            : s.id === "worker"
                              ? t("services.details.worker", {
                                  count: live ? (live.now?.queue ?? 0) : state.queue,
                                })
                              : s.id === "db"
                                ? t("services.details.db", {
                                    size: number(
                                      (live ? (live.now?.dbSizeMiB ?? 0) : state.dbSizeMiB) / 1024,
                                      1,
                                    ),
                                    lag: live ? (live.now?.walLagMinutes ?? "—") : (lag?.minutes ?? "—"),
                                  })
                                : s.id === "proxy"
                                  ? t("services.details.proxy", { date: formatDate(state.certificateUntil) })
                                  : t("services.details.updater", { time: localTime(state.lastCheckAt) })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card className="gap-0 overflow-hidden py-0" data-testid="update-history">
              <div className="border-b border-border px-4 py-3.5">
                <b className="text-[15px] font-bold">{t("history.title")}</b>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[13px]">
                  <thead>
                    <tr className="text-left text-[11px] tracking-[0.04em] text-muted-foreground uppercase">
                      <th scope="col" className="px-4 py-2.5 font-semibold">
                        {t("history.cols.version")}
                      </th>
                      <th scope="col" className="px-2 py-2.5 font-semibold">
                        {t("history.cols.when")}
                      </th>
                      <th scope="col" className="px-2 py-2.5 font-semibold">
                        {t("history.cols.who")}
                      </th>
                      <th scope="col" className="px-2 py-2.5 font-semibold">
                        {t("history.cols.duration")}
                      </th>
                      <th scope="col" className="py-2.5 pr-4 pl-2 font-semibold">
                        {t("history.cols.result")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.history.map((e, i) => (
                      <tr key={e.id} className={cn("border-t border-border", i % 2 === 1 && "bg-[#FAFBFC]")}>
                        <th scope="row" className="px-4 py-2.5 text-left font-semibold whitespace-nowrap">
                          {historyVersion(e)}
                        </th>
                        <td className="px-2 py-2.5 whitespace-nowrap">
                          {dayMonth(e.at)} {localTime(e.at)}
                        </td>
                        <td className="px-2 py-2.5">{personName(e.by)}</td>
                        <td className="px-2 py-2.5 whitespace-nowrap">
                          {t("run.minutes", { n: e.minutes })}
                        </td>
                        <td
                          className={cn(
                            "py-2.5 pr-4 pl-2 font-semibold",
                            e.result === "ok" && "text-success",
                            e.result === "rolledBackThenOk" && "text-[#8A5200]",
                            e.result === "rolledBack" && "text-destructive",
                          )}
                        >
                          {t(`history.results.${e.result}`)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>
        )}

        <span className="text-[12.5px] text-ink-soft">{t("alerts")}</span>
        {!updates && (
          <span className="text-[12.5px] text-ink-soft" data-testid="server-demo-note">
            {t("demo")}
          </span>
        )}
      </div>

      <ConfirmDialog
        open={dialog !== null}
        title={dialog?.title ?? ""}
        body={dialog?.body ?? ""}
        note={dialog && "note" in dialog ? dialog.note : undefined}
        confirmLabel={dialog?.confirmLabel ?? ""}
        cancelLabel={t("cancel")}
        destructive={dialog?.destructive}
        onCancel={() => setPending(null)}
        onConfirm={confirm}
      />
    </ScreenState>
  );
}

const SPARK_W = 240;
const SPARK_H = 40;

/** A 0–100 line of the last day; steps without data leave a gap. */
function Sparkline({ values, label }: { values: readonly (number | null)[]; label: string }) {
  const step = values.length > 1 ? SPARK_W / (values.length - 1) : SPARK_W;
  const y = (v: number) => SPARK_H - (Math.max(0, Math.min(100, v)) / 100) * SPARK_H;
  const parts: string[] = [];
  let open = false;
  values.forEach((v, i) => {
    if (v === null) {
      open = false;
      return;
    }
    parts.push(`${open ? "L" : "M"}${(i * step).toFixed(1)} ${y(v).toFixed(1)}`);
    open = true;
  });
  return (
    <svg
      viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
      className="h-10 w-full"
      role="img"
      aria-label={label}
      preserveAspectRatio="none"
    >
      <line x1="0" y1={SPARK_H} x2={SPARK_W} y2={SPARK_H} className="stroke-border" strokeWidth="1" />
      <path d={parts.join(" ")} fill="none" className="stroke-primary" strokeWidth="1.6" />
    </svg>
  );
}

/** The last 24 hours of processor, memory and disk, and the last incident (B-44b). */
function DayCard({ live }: { live: ServerHealthLive }) {
  const t = useTranslations("server");
  const series = (key: keyof Omit<ServerHealthPoint, "at">) => live.day.map((p) => p[key]);
  const lastKnown = (values: readonly (number | null)[]) =>
    [...values].reverse().find((v) => v !== null) ?? null;
  const hasData = live.day.some((p) => p.cpu !== null || p.memory !== null || p.disk !== null);
  const incident = live.lastIncident;
  return (
    <Card className="gap-3 px-4 py-3.5" data-testid="server-day">
      <CardLabel>{t("day.title")}</CardLabel>
      {hasData ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {(["cpu", "memory", "disk"] as const).map((key) => {
            const values = series(key);
            const now = lastKnown(values);
            return (
              <div key={key} className="flex flex-col gap-1" data-testid={`server-day-${key}`}>
                <span className="flex justify-between text-[12.5px]">
                  <b className="font-semibold">{t(`day.${key}`)}</b>
                  {now !== null && (
                    <span className="text-ink-soft tabular-nums">{t("day.now", { value: now })}</span>
                  )}
                </span>
                <Sparkline values={values} label={t(`day.${key}`)} />
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-[13px] text-ink-soft">{t("day.empty")}</p>
      )}
      <p className="text-[12.5px] text-ink-soft" data-testid="server-incident">
        {incident
          ? t("incident.last", {
              kind: t(`incident.kinds.${incident.kind}`),
              when: `${dayMonth(incident.at)} ${localTime(incident.at)}`,
            })
          : t("incident.none")}
      </p>
    </Card>
  );
}
