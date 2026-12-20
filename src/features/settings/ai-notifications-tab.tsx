"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useDemoRole } from "@/components/shell/demo-role";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import {
  aiConnections,
  aiRoutes,
  aiSpend,
  aiUseCases,
  notificationRules,
  notificationTime,
  telegramBot,
  telegramRecipients,
  type AiConnection,
  type AiRoute,
  type AiUseCase,
  type ConnectionStatus,
  type NotificationRule,
  type TelegramBot,
  type TelegramRecipient,
} from "@/demo/settings";
import { formatMoney, formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ConnectionForm } from "./connection-form";
import { recordTest, saveConnection, setRoute, updateRule, type ConnectionDraft } from "./logic";
import {
  saveNotificationRuleAction,
  saveQuietHoursAction,
  type NotificationActionResult,
} from "./notification-actions";
import { RulesCard, type QuietHours, type RuleChange } from "./rules-card";
import type { NotificationScreen } from "@/server/settings/notifications";
import type { TelegramCardData } from "@/server/settings/telegram";
import { ServerTelegramCard, TelegramCard } from "./telegram-card";

const selectClass = "min-h-11 rounded-md border border-input bg-card px-2.5 text-[13px] text-ink md:min-h-9";

/** Alerts the owner is asked to confirm before switching off (B-32b). */
const SAFETY_EVENTS: ReadonlySet<string> = new Set(["backupFailed", "newDeviceLogin"]);

/** Id of a new connection in the demo; Phase B uses the database id. */
function newConnectionId(): string {
  return `conn-${Date.now().toString(36)}`;
}

function StatusText({ status }: { status: ConnectionStatus }) {
  const t = useTranslations("settings.status");
  if (status.kind === "ok")
    return <span className="font-semibold text-success">{t("ok", { ms: status.latencyMs })}</span>;
  if (status.kind === "error") return <span className="font-semibold text-destructive">{t("error")}</span>;
  return <span className="font-semibold text-[#8A5200]">{t("untested")}</span>;
}

/**
 * Settings → «ИИ и уведомления» (S-24, mockup Settings, docs/BACKEND.md §16):
 * AI connections and their edit form, which model serves what, the AI spend
 * line, the Telegram bot with recipients and the notification rules.
 * Changes stay in the browser in the prototype; keys and tokens never do.
 * With the database `telegram` carries the owner's real bot (B-06c) and
 * `notifications` the stored rules and quiet hours, saved on each change (B-32b).
 */
export function AiNotificationsTab({
  telegram = null,
  notifications = null,
}: {
  telegram?: TelegramCardData | null;
  notifications?: NotificationScreen | null;
}) {
  const t = useTranslations("settings");
  const [role] = useDemoRole();
  const [connections, setConnections] = useState<readonly AiConnection[]>(aiConnections);
  const [routes, setRoutes] = useState<readonly AiRoute[]>(aiRoutes);
  const [selected, setSelected] = useState<string>("claude-reports");
  const [bot, setBot] = useState<TelegramBot>(telegramBot);
  const [recipients, setRecipients] = useState<readonly TelegramRecipient[]>(telegramRecipients);
  const [rules, setRules] = useState<readonly NotificationRule[]>(notifications?.rules ?? notificationRules);
  const [quiet, setQuiet] = useState<QuietHours>(
    notifications?.quiet ?? { from: notificationTime.quietFrom, to: notificationTime.quietTo },
  );
  const [savingRules, setSavingRules] = useState(false);
  const [formVersion, setFormVersion] = useState(0);
  const formRef = useRef<HTMLDivElement>(null);

  const editing = connections.find((c) => c.id === selected) ?? null;

  const select = (id: string) => {
    setSelected(id);
    setFormVersion((v) => v + 1);
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  };

  const save = (draft: ConnectionDraft, tested: ConnectionStatus | null) => {
    const result = saveConnection(role, connections, editing?.id ?? null, draft, newConnectionId());
    const next = tested ? recordTest(role, result.connections, result.saved.id, tested) : result.connections;
    setConnections(next);
    if (!editing) {
      setSelected(result.saved.id);
      setFormVersion((v) => v + 1);
    }
    const key = result.changes.find((c) => c.field === "key");
    toast(
      result.changes.length === 0
        ? t("form.unchanged")
        : key
          ? t("form.savedKey", { name: result.saved.name, last4: key.to })
          : t("form.saved", { name: result.saved.name }),
    );
  };

  const tr = useTranslations("settings.rules");

  /** With the database: show the change, save it, then show what was stored (or undo it). */
  const persist = async (
    shown: { rules: readonly NotificationRule[]; quiet: QuietHours },
    request: () => Promise<NotificationActionResult>,
    okText: string,
  ) => {
    const before = { rules, quiet };
    setRules(shown.rules);
    setQuiet(shown.quiet);
    setSavingRules(true);
    try {
      const result = await request();
      if (result.status === "ok") {
        setRules(result.screen.rules);
        setQuiet(result.screen.quiet);
        toast(okText);
        return;
      }
      if (result.status === "unchanged") return;
      setRules(before.rules);
      setQuiet(before.quiet);
      toast(tr(result.status === "forbidden" ? "forbidden" : "failed"));
    } catch {
      setRules(before.rules);
      setQuiet(before.quiet);
      toast(tr("failed"));
    } finally {
      setSavingRules(false);
    }
  };

  const changeRule = (rule: NotificationRule, patch: RuleChange) => {
    // Backup failures and new-device sign-ins are safety alerts: switching one off asks first.
    if (
      patch.enabled === false &&
      SAFETY_EVENTS.has(rule.event) &&
      !window.confirm(tr("confirmOff", { event: tr(`events.${rule.event}`) }))
    )
      return;
    const next = updateRule(notifications ? "owner" : role, rules, rule.event, patch);
    if (!notifications) return setRules(next);
    const saved = next.find((r) => r.event === rule.event)!;
    void persist(
      { rules: next, quiet },
      () =>
        saveNotificationRuleAction({
          event: rule.event,
          enabled: saved.enabled,
          delivery: saved.delivery,
          at: saved.at,
        }),
      tr("saved", { event: tr(`events.${rule.event}`) }),
    );
  };

  const changeQuiet = (next: QuietHours) => {
    if (next.from === next.to) return;
    if (!notifications) return setQuiet(next);
    void persist(
      { rules, quiet: next },
      () => saveQuietHoursAction(next),
      tr("quietSaved", { from: next.from, to: next.to }),
    );
  };

  const route = (useCase: AiUseCase, connectionId: string, fallbackId: string | null) =>
    setRoutes(setRoute(role, routes, connections, useCase, connectionId, fallbackId));

  return (
    <ScreenState
      skeleton={
        <div className="flex flex-col gap-4">
          <SkeletonBlock className="h-72" />
          <SkeletonBlock className="h-96" />
        </div>
      }
      empty={{ text: t("empty") }}
      isEmpty={connections.length === 0}
    >
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(340px,1fr)]">
          <Card className="gap-0 overflow-hidden py-0" data-testid="ai-connections">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3.5">
              <h1 className="text-lg font-bold">{t("ai.title")}</h1>
              <Button
                variant="outline"
                className="min-h-11"
                onClick={() => select("new")}
                aria-pressed={selected === "new"}
              >
                {t("ai.add")}
              </Button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[700px] border-collapse text-[13px]">
                <thead>
                  <tr className="text-left text-[11px] tracking-[0.04em] text-muted-foreground uppercase">
                    <th scope="col" className="px-4 py-2.5 font-semibold">
                      {t("ai.cols.name")}
                    </th>
                    <th scope="col" className="px-2 py-2.5 font-semibold">
                      {t("ai.cols.type")}
                    </th>
                    <th scope="col" className="px-2 py-2.5 font-semibold">
                      {t("ai.cols.endpoint")}
                    </th>
                    <th scope="col" className="px-2 py-2.5 font-semibold">
                      {t("ai.cols.model")}
                    </th>
                    <th scope="col" className="px-2 py-2.5 font-semibold">
                      {t("ai.cols.key")}
                    </th>
                    <th scope="col" className="py-2.5 pr-4 pl-2 font-semibold">
                      {t("ai.cols.status")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {connections.map((c, i) => (
                    <tr
                      key={c.id}
                      className={cn(
                        "border-t border-border",
                        i % 2 === 1 && "bg-[#FAFBFC]",
                        c.id === selected && "bg-accent-soft",
                      )}
                    >
                      <th scope="row" className="px-4 py-1 text-left font-semibold">
                        <button
                          type="button"
                          className="min-h-10 text-left underline-offset-2 hover:underline"
                          aria-pressed={c.id === selected}
                          aria-label={t("ai.edit", { name: c.name })}
                          onClick={() => select(c.id)}
                        >
                          {c.name}
                        </button>
                      </th>
                      <td className="px-2 py-2.5">{t(`types.${c.type}`)}</td>
                      <td className="px-2 py-2.5 text-ink-soft">{c.baseUrl}</td>
                      <td className="px-2 py-2.5">{c.model}</td>
                      <td className="px-2 py-2.5 font-mono tabular-nums">
                        {c.keyLast4 ? `••••${c.keyLast4}` : "—"}
                      </td>
                      <td className="py-2.5 pr-4 pl-2">
                        <StatusText status={c.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div
              className="flex flex-col gap-2.5 border-t border-border px-4 py-3.5 text-[13px]"
              data-testid="ai-routes"
            >
              <CardLabel>{t("routes.label")}</CardLabel>
              {aiUseCases.map((useCase) => {
                const r = routes.find((x) => x.useCase === useCase);
                if (!r) return null;
                const label = t(`routes.useCases.${useCase}`);
                return (
                  <div key={useCase} className="flex flex-wrap items-center justify-between gap-2">
                    <span>{label}</span>
                    <span className="flex flex-wrap gap-2">
                      <select
                        aria-label={t("routes.primary", { useCase: label })}
                        value={r.connectionId}
                        onChange={(e) => route(useCase, e.target.value, r.fallbackId)}
                        className={selectClass}
                      >
                        {connections.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label={t("routes.fallback", { useCase: label })}
                        value={r.fallbackId ?? ""}
                        onChange={(e) => route(useCase, r.connectionId, e.target.value || null)}
                        className={selectClass}
                      >
                        <option value="">{t("routes.noFallback")}</option>
                        {connections
                          .filter((c) => c.id !== r.connectionId)
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {t("routes.fallbackOption", { name: c.name })}
                            </option>
                          ))}
                      </select>
                    </span>
                  </div>
                );
              })}
              <span className="text-[12.5px] text-ink-soft" data-testid="ai-spend">
                {t("routes.spend", {
                  month: Number(aiSpend.month.slice(5, 7)),
                  spent: formatMoney(aiSpend.monthCents),
                  cap: formatMoneyWhole(aiSpend.totalDailyCapCents),
                })}
              </span>
            </div>
          </Card>

          <Card className="gap-3 p-4" ref={formRef}>
            <ConnectionForm
              key={`${selected}-${formVersion}`}
              connection={editing}
              connections={connections}
              onSave={save}
              onTested={(status) =>
                editing && setConnections(recordTest(role, connections, editing.id, status))
              }
            />
          </Card>
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(340px,1fr)_minmax(0,1.7fr)]">
          {telegram ? (
            <ServerTelegramCard initial={telegram} />
          ) : (
            <TelegramCard
              role={role}
              bot={bot}
              onBot={setBot}
              recipients={recipients}
              onRecipients={setRecipients}
            />
          )}
          <RulesCard
            rules={rules}
            quiet={quiet}
            onChange={changeRule}
            onQuiet={changeQuiet}
            onServer={notifications !== null}
            busy={savingRules}
          />
        </div>
      </div>
    </ScreenState>
  );
}
