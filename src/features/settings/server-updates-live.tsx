"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, Circle, LoaderCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { authInputClass } from "@/features/auth/auth-frame";
import { localDate, localTime } from "@/features/backups/logic";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import type { LiveHistoryRow, LiveRun, LiveStep, ServerUpdatesLive } from "./server-updates-data";
import {
  NIGHT_REBOOT,
  blocker,
  canCheck,
  canRollback,
  databaseNote,
  installTarget,
  isActive,
  minutesOf,
  nightRebootAt,
  noteLines,
  requestView,
} from "./server-updates-logic";
import {
  checkUpdatesAction,
  installUpdateAction,
  rebootServerAction,
  rollbackUpdateAction,
  type UpdaterActionResult,
} from "./updater-actions";

/** How often the screen re-reads the database while a command or a run is going on, and otherwise. */
const REFRESH_MS = 4_000;
const IDLE_REFRESH_MS = 45_000;
const PROBE_TIMEOUT_MS = 5_000;

/**
 * Whether the panel answers now. A refresh that meets an error page falls back to a full page
 * load (Next.js), which would leave this screen for a 502 page while the panel restarts, so the
 * screen asks the health endpoint first and re-reads only when it answers.
 */
async function panelAnswers(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const response = await fetch("/api/health", { cache: "no-store", signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
const REBOOT_MINUTES = 2;

const when = (instant: string) => `${formatDate(localDate(instant)).slice(0, 5)} ${localTime(instant)}`;

type Confirm = { password: string; code: string };
type Pending =
  | { kind: "install"; version: string }
  | { kind: "rollback"; version: string }
  | { kind: "rebootNow" }
  | { kind: "rebootNight" }
  | { kind: "rebootCancel" };

function StepIcon({ status }: { status: LiveStep["status"] }) {
  if (status === "done")
    return <Check aria-hidden className="size-4 shrink-0 text-success" strokeWidth={2.4} />;
  if (status === "failed")
    return <X aria-hidden className="size-4 shrink-0 text-destructive" strokeWidth={2.4} />;
  if (status === "running")
    return <LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin text-primary" />;
  return <Circle aria-hidden className="size-4 shrink-0 text-muted-foreground" />;
}

/**
 * Settings → «Сервер и обновления» on a real server (B-43b-2, docs/BACKEND.md §18):
 * the agent's state from the database, the owner's commands (install, rollback and
 * restart after the password and the 2FA code) and the history. Every command is a
 * row the worker sends to the agent; the screen follows it by re-reading the
 * database every few seconds while something is going on.
 */
export function UpdatesPanel({
  updates: u,
  serverMeta,
}: {
  updates: ServerUpdatesLive;
  /** B-44b: uptime, incidents and database figures, shown with the containers. */
  serverMeta?: { header: string; details: string | null };
}) {
  const t = useTranslations("server");
  const tu = useTranslations("server.updates");
  const router = useRouter();
  const [pending, setPending] = useState<Pending | null>(null);
  const [checking, startCheck] = useTransition();
  const [now, setNow] = useState(() => new Date());
  const [restarting, setRestarting] = useState(false);

  const reread = useCallback(async () => {
    setNow(new Date());
    if (await panelAnswers()) {
      setRestarting(false);
      router.refresh();
    } else setRestarting(true);
  }, [router]);

  // Closely while something goes on, slowly otherwise: a link that comes back, or a run started
  // elsewhere, shows by itself.
  const active = isActive(u, now);
  useEffect(() => {
    const timer = setInterval(() => void reread(), active || restarting ? REFRESH_MS : IDLE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, restarting, reread]);

  const view = requestView(u, now);
  const stop = blocker(u, now);
  const target = installTarget(u, now);
  const commandName = (c: string) => tu(`request.commands.${c}` as "request.commands.check");
  const reason = (code: string) =>
    [
      "BUSY",
      "NOTHING",
      "INVALID",
      "NOT_SET_UP",
      "AGENT_UNREACHABLE",
      "BAD_RELEASE",
      "NOT_FOUND",
      "FAILED",
      "PREVIOUS_CHANGED",
      "STATUS_UNAVAILABLE",
    ].includes(code)
      ? tu(`request.codes.${code}` as "request.codes.BUSY")
      : tu("request.codes.other", { code });

  const check = () =>
    startCheck(async () => {
      let result: UpdaterActionResult | null = null;
      try {
        result = await checkUpdatesAction();
      } catch {
        // No connection, or a page from before an update: whether it was sent is not known.
        toast.error(tu("reauth.errors.unknown_sent"));
      }
      if (result?.status === "ok") toast(tu("checkSent"));
      else if (result) toast.error(tu(`reauth.errors.${result.status}` as "reauth.errors.error"));
      await reread();
    });

  const send = async (p: Pending, confirm: Confirm): Promise<UpdaterActionResult | "unknown"> => {
    try {
      if (p.kind === "install") return await installUpdateAction(p.version, confirm);
      if (p.kind === "rollback") return await rollbackUpdateAction(p.version, confirm);
      if (p.kind === "rebootNow") return await rebootServerAction("now", confirm);
      if (p.kind === "rebootNight") return await rebootServerAction(nightRebootAt(new Date()), confirm);
      return await rebootServerAction("cancel", confirm);
    } catch {
      return "unknown";
    }
  };

  const dialog = pending
    ? pending.kind === "install"
      ? {
          title: t("install.confirmTitle", { version: `v${pending.version}` }),
          // The count is the latest release's; when another goes first it is not that one's.
          body:
            u.latest && pending.version === u.latest.version
              ? tu("install.body", {
                  version: `v${pending.version}`,
                  migrations: u.latest.migrations,
                  from: u.version ? `v${u.version}` : "—",
                })
              : tu("install.bodyFirst", {
                  version: `v${pending.version}`,
                  from: u.version ? `v${u.version}` : "—",
                }),
          confirm: t("install.confirm"),
          destructive: false,
        }
      : pending.kind === "rollback"
        ? {
            title: t("rollback.confirmTitle", { version: `v${pending.version}` }),
            body: tu("rollback.body", { version: `v${pending.version}` }),
            confirm: t("rollback.confirm", { version: `v${pending.version}` }),
            destructive: true,
          }
        : pending.kind === "rebootNow"
          ? {
              title: t("reboot.confirmTitle"),
              body: t("reboot.confirmBody", { minutes: REBOOT_MINUTES, time: NIGHT_REBOOT }),
              confirm: t("reboot.confirm"),
              destructive: true,
            }
          : pending.kind === "rebootNight"
            ? {
                title: tu("reboot.laterTitle", { time: NIGHT_REBOOT }),
                body: tu("reboot.laterBody", { time: NIGHT_REBOOT, minutes: REBOOT_MINUTES }),
                confirm: tu("reboot.laterConfirm", { time: NIGHT_REBOOT }),
                destructive: false,
              }
            : {
                title: tu("reboot.cancelTitle"),
                body: tu("reboot.cancelBody"),
                confirm: tu("reboot.cancelConfirm"),
                destructive: false,
              }
    : null;

  const agentNote =
    u.agent === "ok"
      ? null
      : u.agent === "unreachable"
        ? u.syncedAt
          ? tu("agent.unreachable", { time: when(u.syncedAt) })
          : tu("agent.unreachableNever")
        : tu(`agent.${u.agent}` as "agent.never");

  return (
    <>
      {restarting && (
        <div
          className="rounded-xl border border-[#E5B867] bg-[#FFF4E0] px-4 py-3 text-[13.5px] text-[#5C3B00]"
          data-testid="panel-restarting"
          role="status"
        >
          {tu("restarting")}
        </div>
      )}
      {agentNote && (
        <div
          className="rounded-xl border border-[#E5B867] bg-[#FFF4E0] px-4 py-3 text-[13.5px] text-[#5C3B00]"
          data-testid="updater-agent"
          data-link={u.agent}
          role="status"
        >
          {agentNote}
        </div>
      )}

      {(u.reboot.required || u.reboot.scheduledFor) && (
        <div
          className="flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-xl border border-[#E5B867] bg-[#FFF4E0] px-4 py-3 text-[13.5px] text-[#5C3B00]"
          data-testid="reboot-banner"
          role="status"
        >
          <b className="font-bold">{t("reboot.title")}</b>
          <span className="flex-[1_1_300px]">
            {u.reboot.scheduledFor
              ? tu("reboot.scheduledAt", { when: when(u.reboot.scheduledFor), minutes: REBOOT_MINUTES })
              : t("reboot.body", { minutes: REBOOT_MINUTES })}
            {u.reboot.packages.length > 0 && (
              <span className="block text-[12.5px]">
                {tu("reboot.packages", { list: u.reboot.packages.slice(0, 6).join(", ") })}
              </span>
            )}
          </span>
          {u.reboot.scheduledFor ? (
            <Button
              variant="outline"
              className="min-h-11 bg-white"
              disabled={u.agent !== "ok" || u.request?.waiting}
              onClick={() => setPending({ kind: "rebootCancel" })}
            >
              {t("reboot.cancel")}
            </Button>
          ) : (
            <span className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                className="min-h-11 bg-white"
                disabled={stop !== null}
                onClick={() => setPending({ kind: "rebootNight" })}
              >
                {t("reboot.night", { time: NIGHT_REBOOT })}
              </Button>
              <Button
                variant="outline"
                className="min-h-11 bg-white"
                disabled={stop !== null}
                onClick={() => setPending({ kind: "rebootNow" })}
              >
                {t("reboot.now")}
              </Button>
            </span>
          )}
        </div>
      )}

      {view.kind !== "none" && (
        <p
          className={cn(
            "rounded-lg px-3.5 py-2.5 text-[13.5px]",
            view.kind === "refused" || view.kind === "expired"
              ? "bg-[#FDECEC] text-destructive"
              : view.kind === "unknown"
                ? "bg-[#FFF4E0] text-[#5C3B00]"
                : "bg-surface text-ink-soft",
          )}
          data-testid="updater-request"
          data-kind={view.kind}
          role="status"
          aria-live="polite"
        >
          {view.kind === "refused"
            ? tu("request.refused", {
                command: commandName(view.command),
                reason: view.message
                  ? `${reason(view.code)} (${tu("request.serverSays", { message: view.message })})`
                  : reason(view.code),
              })
            : tu(`request.${view.kind}`, { command: commandName(view.command) })}
        </p>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(340px,1fr)]">
        <VersionCard
          u={u}
          now={now}
          target={target}
          checking={checking}
          onCheck={check}
          onInstall={(version) => setPending({ kind: "install", version })}
          onRollback={(version) => setPending({ kind: "rollback", version })}
        />
        <RunCard run={u.run} hasHistory={u.history.length > 0} />
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(340px,1fr)]">
        <HistoryCard rows={u.history} />
        <ContainersCard u={u} meta={serverMeta} />
      </div>

      {pending && dialog && (
        <ReauthDialog
          title={dialog.title}
          body={dialog.body}
          confirmLabel={dialog.confirm}
          destructive={dialog.destructive}
          onCancel={() => setPending(null)}
          onSend={async (confirm) => {
            const result = await send(pending, confirm);
            if (result !== "unknown" && result.status === "ok") {
              setPending(null);
              toast(tu("sent"));
            }
            if (result === "unknown" || result.status === "ok" || result.status === "stale") await reread();
            return result;
          }}
        />
      )}
    </>
  );
}

function VersionCard({
  u,
  now,
  target,
  checking,
  onCheck,
  onInstall,
  onRollback,
}: {
  u: ServerUpdatesLive;
  now: Date;
  target: string | null;
  checking: boolean;
  onCheck: () => void;
  onInstall: (version: string) => void;
  onRollback: (version: string) => void;
}) {
  const t = useTranslations("server");
  const tu = useTranslations("server.updates");
  const stop = blocker(u, now);
  const lines = u.latest ? noteLines(u.latest.notes) : [];
  const installFirst = u.latest && u.next && u.next !== u.latest.version;
  return (
    <Card className="gap-3 p-4 text-[13.5px]" data-testid="version-card">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col">
          <CardLabel>{t("version.label")}</CardLabel>
          <h1 className="mt-1 text-[22px] font-bold">
            {u.version ? tu("version.installed", { version: `v${u.version}` }) : tu("version.unknown")}
          </h1>
          <span className="text-muted-foreground" data-testid="previous-version">
            {u.previousVersion
              ? tu("version.previous", { version: `v${u.previousVersion}` })
              : tu("version.noPrevious")}
          </span>
        </div>
        <span
          className={cn(
            "rounded-full px-2.5 py-1 text-xs font-bold",
            u.latest ? "bg-[#E6F4EC] text-[#14532D]" : "bg-surface text-ink-soft",
          )}
          data-testid="version-badge"
        >
          {u.latest
            ? t("version.available", {
                version: `v${u.latest.version}`,
                date: u.latest.publishedAt ? formatDate(localDate(u.latest.publishedAt)).slice(0, 5) : "—",
              })
            : u.lastCheckAt
              ? t("version.latest")
              : tu("version.notChecked")}
        </span>
      </div>
      {u.latest && (
        <div
          className="flex flex-col gap-1.5 rounded-lg bg-[#F4F6F8] px-3.5 py-3"
          data-testid="release-notes"
        >
          <b className="font-semibold">{t("version.notesTitle", { version: `v${u.latest.version}` })}</b>
          {lines.length > 0 && (
            <ul className="flex flex-col gap-1">
              {lines.map((line) => (
                <li key={line}>• {line}</li>
              ))}
            </ul>
          )}
          <span className="text-[12.5px] text-muted-foreground">
            {t("version.notesMeta", {
              migrations: u.latest.migrations,
              reboot: u.latest.requiresReboot ? "yes" : "no",
            })}
          </span>
          {installFirst && (
            <span className="text-[12.5px] font-semibold text-[#8A5200]" data-testid="install-first">
              {tu("version.installFirst", { latest: `v${u.latest.version}`, next: `v${u.next}` })}
            </span>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" className="min-h-11" onClick={onCheck} disabled={!canCheck(u) || checking}>
          {t("version.check")}
        </Button>
        {u.next && (
          <Button className="min-h-11" onClick={() => target && onInstall(target)} disabled={!target}>
            {t("version.install", { version: `v${u.next}` })}
          </Button>
        )}
        <Button
          variant="outline"
          className="min-h-11"
          onClick={() => u.previousVersion && onRollback(u.previousVersion)}
          disabled={!canRollback(u, now)}
        >
          {t("version.rollback")}
        </Button>
      </div>
      {(stop === "busy" || stop === "waiting" || u.reboot.scheduledFor) && (
        <span className="text-[12.5px] font-semibold text-ink-soft" data-testid="updater-blocked">
          {tu(`blocked.${u.reboot.scheduledFor && stop === null ? "reboot" : (stop as "busy")}`)}
        </span>
      )}
      <span className="text-[12.5px] text-ink-soft">{tu("version.footnote")}</span>
      <span className="text-[12.5px] text-ink-soft" data-testid="last-check">
        {u.lastCheckAt
          ? t("version.lastCheck", {
              date: formatDate(localDate(u.lastCheckAt)).slice(0, 5),
              time: localTime(u.lastCheckAt),
            })
          : tu("version.neverChecked")}
      </span>
    </Card>
  );
}

function RunCard({ run, hasHistory }: { run: LiveRun | null; hasHistory: boolean }) {
  const t = useTranslations("server");
  const tu = useTranslations("server.updates");
  if (!run)
    return (
      <Card className="gap-2.5 p-4 text-[13px] text-ink-soft" data-testid="update-run">
        {hasHistory ? tu("run.nothingCurrent") : tu("run.none")}
      </Card>
    );
  const what =
    run.kind === "install"
      ? tu("run.install", { version: `v${run.version ?? "?"}` })
      : tu("run.rollback", { version: `v${run.version ?? "?"}` });
  const note = databaseNote(run);
  const duration = (s: LiveStep) =>
    s.seconds === null
      ? t(`run.status.${s.status}`)
      : s.seconds >= 60
        ? t("run.minutes", { n: Math.round(s.seconds / 60) })
        : t("run.seconds", { n: s.seconds });
  return (
    <Card className="gap-2.5 p-4" data-testid="update-run" data-outcome={run.outcome} aria-live="polite">
      <CardLabel>
        {run.outcome === "running"
          ? tu("run.running", { what })
          : tu("run.last", {
              what,
              date: formatDate(localDate(run.startedAt)).slice(0, 5),
              time: localTime(run.startedAt),
            })}
      </CardLabel>
      <ol className="flex flex-col gap-2.5">
        {run.steps.map((s) => (
          <li
            key={s.step}
            className={cn("flex flex-col gap-0.5 text-[13px]", s.status === "pending" && "text-ink-soft")}
            data-status={s.status}
          >
            <span className="flex items-center gap-2.5">
              <StepIcon status={s.status} />
              <span className="flex-1">
                {s.step === "migrate"
                  ? run.migrations === null
                    ? tu("run.migrateUnknown")
                    : t("run.steps.migrate", { count: run.migrations })
                  : t(`run.steps.${s.step}`)}
              </span>
              <span className={cn("text-muted-foreground", s.status === "failed" && "text-destructive")}>
                {duration(s)}
              </span>
            </span>
            {s.detail && (s.status === "failed" || s.step === "backup") && (
              <span className="pl-6.5 text-[12px] break-words text-ink-soft">{s.detail}</span>
            )}
          </li>
        ))}
      </ol>
      <span
        className={cn(
          "border-t border-border pt-1.5 text-[13px] font-semibold",
          run.outcome === "done" && "text-success",
          (run.outcome === "rolled_back" || run.outcome === "failed") && "text-destructive",
          (run.outcome === "running" || run.outcome === "aborted") && "text-ink-soft",
        )}
        data-testid="update-outcome"
      >
        {run.outcome === "done"
          ? tu("run.outcomes.done", { minutes: minutesOf(run.seconds) ?? 1 })
          : run.outcome === "rolled_back"
            ? tu("run.outcomes.rolled_back", { from: run.fromVersion ? `v${run.fromVersion}` : "—" })
            : run.outcome === "running"
              ? tu(run.kind === "rollback" ? "run.outcomes.runningRollback" : "run.outcomes.runningInstall")
              : tu(`run.outcomes.${run.outcome}`)}
      </span>
      {note && (
        <p
          className={cn(
            "rounded-lg px-3 py-2 text-[12.5px]",
            note === "unchanged"
              ? "bg-surface text-ink-soft"
              : note === "changedFailed"
                ? "bg-[#FDECEC] text-destructive"
                : "bg-[#FFF4E0] text-[#5C3B00]",
          )}
          data-testid="update-database"
          data-note={note}
        >
          {note === "changed" || note === "changedFailed"
            ? run.beforeMigrationAt
              ? tu(`db.${note}`, { time: when(run.beforeMigrationAt) })
              : tu(`db.${note}NoTime`)
            : tu(`db.${note}`)}
        </p>
      )}
    </Card>
  );
}

/** A planned restart's time from its history message («на 2026-12-23T04:15:00-03:00»), or null. */
function plannedAt(message: string | null): string | null {
  const iso = message?.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)/)?.[0];
  return iso && !Number.isNaN(new Date(iso).getTime()) ? iso : null;
}

function HistoryCard({ rows }: { rows: LiveHistoryRow[] }) {
  const t = useTranslations("server");
  const tu = useTranslations("server.updates");
  const label = (r: LiveHistoryRow) =>
    r.kind === "install"
      ? `v${r.version ?? "?"}`
      : r.kind === "rollback"
        ? t("history.rollbackTo", { version: `v${r.version ?? "?"}` })
        : r.outcome === "cancelled"
          ? tu("history.rebootCancelled")
          : plannedAt(r.message)
            ? tu("history.rebootAt", { when: when(plannedAt(r.message)!) })
            : tu("history.rebootNow");
  return (
    <Card className="gap-0 overflow-hidden py-0" data-testid="update-history">
      <div className="border-b border-border px-4 py-3.5">
        <b className="text-[15px] font-bold">{t("history.title")}</b>
      </div>
      {rows.length === 0 ? (
        <p className="px-4 py-3.5 text-[13px] text-ink-soft">{tu("history.empty")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] border-collapse text-[13px]">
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
              {rows.map((r, i) => {
                const note = databaseNote(r);
                const minutes = minutesOf(r.seconds);
                return (
                  <tr
                    key={r.id}
                    className={cn("border-t border-border", i % 2 === 1 && "bg-[#FAFBFC]")}
                    data-outcome={r.outcome}
                  >
                    <th scope="row" className="px-4 py-2.5 text-left font-semibold whitespace-nowrap">
                      {label(r)}
                    </th>
                    <td className="px-2 py-2.5 whitespace-nowrap">{when(r.startedAt)}</td>
                    <td className="px-2 py-2.5">{r.by ?? tu("history.bySystem")}</td>
                    <td className="px-2 py-2.5 whitespace-nowrap">
                      {minutes === null ? "—" : t("run.minutes", { n: minutes })}
                    </td>
                    <td
                      className={cn(
                        "py-2.5 pr-4 pl-2 font-semibold",
                        r.outcome === "done" && "text-success",
                        (r.outcome === "rolled_back" || r.outcome === "failed") && "text-destructive",
                      )}
                    >
                      {tu(`history.results.${r.outcome}`)}
                      {(note === "changed" || note === "changedFailed") && (
                        <span className="block text-[12px] font-normal text-[#8A5200]">
                          {tu("history.dbChanged")}
                        </span>
                      )}
                      {note === "unknown" && (
                        <span className="block text-[12px] font-normal text-[#8A5200]">
                          {tu("history.dbUnknown")}
                        </span>
                      )}
                      {note === "unchanged" && (
                        <span className="block text-[12px] font-normal text-ink-soft">
                          {tu("history.dbUnchanged")}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function ContainersCard({
  u,
  meta,
}: {
  u: ServerUpdatesLive;
  meta?: { header: string; details: string | null };
}) {
  const tu = useTranslations("server.updates");
  return (
    <Card className="gap-0 overflow-hidden py-0" data-testid="server-services">
      <div className="flex flex-wrap justify-between gap-2 border-b border-border px-4 py-3.5">
        <b className="text-[15px] font-bold">{tu("containers.title")}</b>
        {meta && <span className="text-[12.5px] text-ink-soft">{meta.header}</span>}
      </div>
      {u.containers.length === 0 ? (
        <p className="px-4 py-3.5 text-[13px] text-ink-soft">{tu("containers.none")}</p>
      ) : (
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr className="text-left text-[11px] tracking-[0.04em] text-muted-foreground uppercase">
              <th scope="col" className="px-4 py-2.5 font-semibold">
                {tu("containers.cols.service")}
              </th>
              <th scope="col" className="px-2 py-2.5 font-semibold">
                {tu("containers.cols.state")}
              </th>
              <th scope="col" className="py-2.5 pr-4 pl-2 font-semibold">
                {tu("containers.cols.health")}
              </th>
            </tr>
          </thead>
          <tbody>
            {u.containers.map((c) => (
              <tr key={c.service} className="border-t border-border">
                <th scope="row" className="px-4 py-2.5 text-left font-semibold">
                  {c.service}
                </th>
                <td
                  className={cn(
                    "px-2 py-2.5 font-semibold",
                    c.state === "running" ? "text-success" : "text-destructive",
                  )}
                >
                  {c.state ?? "—"}
                </td>
                <td
                  className={cn(
                    "py-2.5 pr-4 pl-2",
                    c.health === "unhealthy" ? "font-semibold text-destructive" : "text-ink-soft",
                  )}
                >
                  {c.health ?? "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {meta?.details && (
        <p className="border-t border-border px-4 py-2.5 text-[12.5px] text-ink-soft">{meta.details}</p>
      )}
      {u.syncedAt && (
        <p className="border-t border-border px-4 py-2.5 text-[12.5px] text-ink-soft">
          {tu("containers.synced", { time: when(u.syncedAt) })}
        </p>
      )}
      {u.certificateUntil && (
        <p className="border-t border-border px-4 py-2.5 text-[12.5px] text-ink-soft">
          {tu("containers.certificate", { date: formatDate(localDate(u.certificateUntil)) })}
        </p>
      )}
    </Card>
  );
}

/** The confirmation of install, rollback and restart: what it does, then the password and the 2FA code (§18.2). */
function ReauthDialog({
  title,
  body,
  confirmLabel,
  destructive,
  onCancel,
  onSend,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  destructive: boolean;
  onCancel: () => void;
  onSend: (confirm: Confirm) => Promise<UpdaterActionResult | "unknown">;
}) {
  const t = useTranslations("server");
  const tu = useTranslations("server.updates");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, startSend] = useTransition();
  const submit = () =>
    startSend(async () => {
      setError(null);
      const result = await onSend({ password, code: code.trim() });
      if (result === "unknown") setError("unknown_sent");
      else if (result.status !== "ok") {
        setError(result.status);
        if (result.status === "wrong_code") setCode("");
      }
    });
  return (
    <Dialog open onOpenChange={(open) => !open && !sending && onCancel()}>
      <DialogContent data-testid="updater-confirm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{body}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <p className="text-[13px] text-ink-soft">{tu("reauth.hint")}</p>
          <label className="flex flex-col gap-1.5 text-sm font-semibold">
            {tu("reauth.password")}
            <input
              type="password"
              autoComplete="current-password"
              className={authInputClass}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-invalid={error === "wrong_password"}
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-semibold">
            {tu("reauth.code")}
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              className={authInputClass}
              value={code}
              onChange={(event) => setCode(event.target.value)}
              aria-invalid={error === "wrong_code"}
            />
          </label>
          {error && (
            <p role="alert" className="text-sm text-destructive" data-testid="updater-confirm-error">
              {tu(`reauth.errors.${error}` as "reauth.errors.error")}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={onCancel}
              disabled={sending}
            >
              {t("cancel")}
            </Button>
            <Button
              type="submit"
              variant={destructive ? "destructive" : "default"}
              className="min-h-11"
              disabled={sending || password.length === 0 || code.trim().length === 0}
            >
              {sending ? tu("reauth.sending") : confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
