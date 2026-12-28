"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { ConfirmDialog } from "@/features/settings/confirm-dialog";
import {
  formatUsd,
  keyProblem,
  parseCapUsd,
  type AiAutoCheckSettings,
  type AiEngineSetting,
  type AutomaticEngine,
} from "@/lib/ai-visibility";
import { formatDate } from "@/lib/dates";
import {
  removeEngineKeyAction,
  saveEngineKeyAction,
  setCapAction,
  setEngineEnabledAction,
  type AiActionResult,
} from "./actions";
import { inputClass } from "./field";

const capText = (cents: number | null) =>
  cents === null ? "" : (cents / 100).toFixed(2).replace(".", ",").replace(",00", "");

/**
 * Settings → «Маркетинг» → «Автопроверка раз в неделю» (C-25, owner): which assistants the panel asks
 * by itself, their keys and the week's budget. A key is typed here and never shown again.
 */
export function AutoCheckCard({ settings, onServer }: { settings: AiAutoCheckSettings; onServer: boolean }) {
  const t = useTranslations("aiVisibility.autoSettings");
  const tName = useTranslations("aiVisibility.check.engines");
  const tStatus = useTranslations("aiVisibility.status");
  const router = useRouter();
  const [typing, setTyping] = useState<AiEngineSetting | null>(null);
  const [removing, setRemoving] = useState<AutomaticEngine | null>(null);
  const [cap, setCap] = useState(capText(settings.capUsdCents));
  const [capError, setCapError] = useState(false);
  const [pending, start] = useTransition();

  const run = (action: () => Promise<AiActionResult>, done: string) =>
    start(async () => {
      const { status } = await action();
      if (status !== "ok") {
        toast.error(tStatus(status));
        return;
      }
      toast(done);
      setTyping(null);
      router.refresh();
    });

  const saveCap = (event: React.FormEvent) => {
    event.preventDefault();
    const cents = parseCapUsd(cap);
    setCapError(cents === null);
    if (cents !== null) run(() => setCapAction(cents), t("capSaved"));
  };

  return (
    <Card className="gap-4 p-4" data-testid="ai-auto-check">
      <div className="flex flex-col gap-1">
        <CardLabel>{t("title")}</CardLabel>
        <p className="text-[13px] text-ink-soft">{t("note")}</p>
        {!onServer && <p className="text-[13px] text-warning">{t("demo")}</p>}
      </div>

      <ul className="flex flex-col">
        {settings.engines.map((e) => (
          <li
            key={e.engine}
            className="flex flex-col gap-1.5 border-t border-border py-3"
            data-testid={`ai-engine-${e.engine}`}
          >
            <span className="flex flex-wrap items-center gap-2 text-sm">
              <b>{tName(e.engine)}</b>
              <Badge variant={e.enabled ? "success" : "neutral"}>
                {e.enabled ? t("onBadge") : e.keyLast4 ? t("offBadge") : t("noKey")}
              </Badge>
            </span>
            <span className="text-xs break-words text-muted-foreground">
              {e.keyLast4 && <>{t("key", { mask: `••••${e.keyLast4}` })} · </>}
              {t("model", { model: e.model })} ·{" "}
              {t("prices", {
                input: formatUsd(e.inputCentsPerMtok),
                output: formatUsd(e.outputCentsPerMtok),
                search: formatUsd(e.searchCentsPerK),
              })}
            </span>
            {onServer && (
              <span className="flex flex-wrap gap-2">
                {e.keyLast4 && (
                  <Button
                    size="sm"
                    variant={e.enabled ? "outline" : "default"}
                    className="min-h-11 md:min-h-8"
                    disabled={pending}
                    onClick={() =>
                      run(
                        () => setEngineEnabledAction(e.engine, !e.enabled),
                        t(e.enabled ? "turnedOff" : "turnedOn", { name: tName(e.engine) }),
                      )
                    }
                  >
                    {e.enabled ? t("turnOff") : t("turnOn")}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  className="min-h-11 md:min-h-8"
                  disabled={pending}
                  onClick={() => setTyping(e)}
                >
                  {e.keyLast4 ? t("replaceKey") : t("addKey")}
                </Button>
                {e.keyLast4 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="min-h-11 text-destructive hover:text-destructive md:min-h-8"
                    disabled={pending}
                    onClick={() => setRemoving(e.engine)}
                  >
                    {t("removeKey")}
                  </Button>
                )}
              </span>
            )}
          </li>
        ))}
        <li className="flex flex-col gap-1.5 border-t border-border py-3" data-testid="ai-engine-gemini">
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <b>{tName("gemini")}</b>
            <Badge variant="neutral">{t("geminiBadge")}</Badge>
          </span>
          <span className="text-xs text-muted-foreground">{t("gemini")}</span>
        </li>
      </ul>

      <form className="flex flex-col gap-1.5 border-t border-border pt-3" onSubmit={saveCap} noValidate>
        <label className="text-sm font-semibold text-ink-soft" htmlFor="ai-cap">
          {t("cap")}
        </label>
        <span className="flex gap-2">
          <input
            id="ai-cap"
            className={`${inputClass} max-w-32 tabular-nums`}
            inputMode="decimal"
            value={cap}
            disabled={!onServer}
            aria-invalid={capError || undefined}
            aria-describedby={capError ? "ai-cap-error" : undefined}
            onChange={(e) => {
              setCap(e.target.value);
              setCapError(false);
            }}
          />
          {onServer && (
            <Button type="submit" variant="outline" className="min-h-11" disabled={pending}>
              {t("save")}
            </Button>
          )}
        </span>
        {capError && (
          <span id="ai-cap-error" className="text-sm text-destructive" role="alert">
            {t("capInvalid")}
          </span>
        )}
        <span className="text-xs text-muted-foreground">{t("capHint")}</span>
        {settings.lastWeek && (
          <span className="text-xs text-muted-foreground">
            {t("lastWeek", {
              date: formatDate(settings.lastWeek.weekStart).slice(0, 5),
              cost: formatUsd(settings.lastWeek.costUsdCents),
            })}
          </span>
        )}
      </form>

      {typing && (
        <KeyDrawer
          key={typing.engine}
          engine={typing.engine}
          pending={pending}
          onClose={() => setTyping(null)}
          onSave={(key) => run(() => saveEngineKeyAction(typing.engine, key), t("saved"))}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        title={removing ? t("removeTitle", { name: tName(removing) }) : ""}
        body={t("removeBody")}
        confirmLabel={t("removeKey")}
        cancelLabel={t("cancel")}
        destructive
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          const engine = removing;
          setRemoving(null);
          if (engine) run(() => removeEngineKeyAction(engine), t("removed"));
        }}
      />
    </Card>
  );
}

/** The key's only field; it closes, and forgets what was typed, once the key is saved. */
function KeyDrawer({
  engine,
  pending,
  onClose,
  onSave,
}: {
  engine: AutomaticEngine;
  pending: boolean;
  onClose: () => void;
  onSave: (key: string) => void;
}) {
  const t = useTranslations("aiVisibility.autoSettings");
  const tName = useTranslations("aiVisibility.check.engines");
  const [key, setKey] = useState("");
  const [problem, setProblem] = useState<ReturnType<typeof keyProblem>>(null);
  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("keyTitle", { name: tName(engine) })}
      description={t("keyNote")}
    >
      <form
        className="flex flex-col gap-4"
        data-testid="ai-key-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const found = keyProblem(engine, key.trim());
          setProblem(found);
          if (found === null) onSave(key.trim());
        }}
      >
        <label className="flex flex-col gap-1.5 text-sm font-semibold text-ink-soft">
          {t("keyLabel")}
          <input
            type="password"
            name="ai-api-key"
            className={inputClass}
            value={key}
            autoComplete="new-password"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={problem ? true : undefined}
            onChange={(e) => {
              setKey(e.target.value);
              setProblem(null);
            }}
          />
          {problem && (
            <span className="font-normal text-destructive" role="alert">
              {problem === "otherAssistant" ? t("keyOther") : t("keyInvalid")}
            </span>
          )}
          <span className="text-xs font-normal text-muted-foreground">{t("keyHint")}</span>
        </label>
        <Button type="submit" size="touch" disabled={pending}>
          {t("save")}
        </Button>
      </form>
    </Drawer>
  );
}
