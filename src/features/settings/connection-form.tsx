"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { CardLabel } from "@/components/ui/card";
import {
  connectionTypes,
  type AiConnection,
  type ConnectionStatus,
  type ConnectionType,
} from "@/demo/settings";
import { cn } from "@/lib/utils";
import {
  draftFrom,
  maskedLast4,
  testConnection,
  validateConnection,
  type ConnectionDraft,
  type ConnectionErrors,
} from "./logic";

const fieldClass =
  "min-h-11 w-full rounded-md border border-input bg-card px-2.5 text-base text-ink md:text-[13.5px] aria-invalid:border-destructive";

type TestResult = ReturnType<typeof testConnection>;

/** What a test was run on: a later save keeps the result only if this still matches. */
function testedShape(d: ConnectionDraft): string {
  return [d.type, d.baseUrl.trim(), d.model.trim(), d.apiKey.trim() !== ""].join("|");
}

interface Props {
  /** The saved connection being edited; null for a new one. */
  connection: AiConnection | null;
  connections: readonly AiConnection[];
  /** Saves a valid draft; returns nothing. The typed key is dropped after the call. */
  onSave: (draft: ConnectionDraft, tested: ConnectionStatus | null) => void;
  onTested: (status: ConnectionStatus) => void;
}

/**
 * «Подключение · …» edit form (mockup Settings). The API key field is
 * write-only (docs/BACKEND.md §16.1): it starts empty, shows the saved key
 * only as `••••last4` in its placeholder, and is cleared after saving.
 */
export function ConnectionForm({ connection, connections, onSave, onTested }: Props) {
  const t = useTranslations("settings");
  const [draft, setDraft] = useState<ConnectionDraft>(() => draftFrom(connection));
  const [errors, setErrors] = useState<ConnectionErrors>({});
  const [test, setTest] = useState<{ result: TestResult; shape: string } | null>(null);
  const editingId = connection?.id ?? null;

  const set = <K extends keyof ConnectionDraft>(key: K, value: ConnectionDraft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
    // A test ran on the key typed then; another key needs its own test. The
    // shape below only knows whether a key was typed, not which one.
    if (key === "apiKey") setTest(null);
  };

  const runTest = () => {
    const result = testConnection(draft, connection, new Date().toISOString());
    setTest({ result, shape: testedShape(draft) });
    const unchanged = connection && testedShape(draft) === testedShape(draftFrom(connection));
    if (unchanged && result.kind === "ok")
      onTested({ kind: "ok", latencyMs: result.latencyMs, testedAt: result.testedAt });
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const found = validateConnection(draft, connections, editingId);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const tested =
      test && test.shape === testedShape(draft) && test.result.kind === "ok"
        ? { kind: "ok" as const, latencyMs: test.result.latencyMs, testedAt: test.result.testedAt }
        : null;
    onSave(draft, tested);
    // Write-only: the typed key leaves the form state as soon as it is saved.
    setDraft((d) => ({ ...d, apiKey: "" }));
  };

  const error = (key: keyof ConnectionDraft) =>
    errors[key] ? (
      <span id={`conn-${key}-error`} className="text-[12.5px] font-normal text-destructive">
        {t(`form.errors.${errors[key]}`)}
      </span>
    ) : null;
  const invalid = (key: keyof ConnectionDraft) => ({
    "aria-invalid": errors[key] ? true : undefined,
    "aria-describedby": errors[key] ? `conn-${key}-error` : undefined,
  });
  const labelClass = "flex flex-col gap-1.5 text-[12.5px] font-semibold text-ink-soft";
  const saved = maskedLast4(connection?.keyLast4 ?? null);

  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="connection-form">
      <CardLabel>{connection ? t("form.title", { name: connection.name }) : t("form.titleNew")}</CardLabel>
      <label className={labelClass}>
        {t("form.name")}
        <input
          value={draft.name}
          onChange={(e) => set("name", e.target.value)}
          className={fieldClass}
          {...invalid("name")}
        />
        {error("name")}
      </label>
      <label className={labelClass}>
        {t("form.type")}
        <select
          value={draft.type}
          onChange={(e) => set("type", e.target.value as ConnectionType)}
          className={fieldClass}
        >
          {connectionTypes.map((type) => (
            <option key={type} value={type}>
              {t(`typesLong.${type}`)}
            </option>
          ))}
        </select>
      </label>
      <label className={labelClass}>
        {t("form.endpoint")}
        <input
          value={draft.baseUrl}
          onChange={(e) => set("baseUrl", e.target.value)}
          placeholder="https://"
          inputMode="url"
          autoCapitalize="off"
          spellCheck={false}
          className={fieldClass}
          {...invalid("baseUrl")}
        />
        {error("baseUrl")}
      </label>
      <label className={labelClass}>
        {t("form.key")}
        <input
          type="password"
          name="ai-api-key"
          value={draft.apiKey}
          onChange={(e) => set("apiKey", e.target.value)}
          placeholder={saved ? t("form.keySaved", { last4: saved }) : t("form.keyEmpty")}
          autoComplete="new-password"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className={fieldClass}
          {...invalid("apiKey")}
        />
        {error("apiKey")}
      </label>
      <label className={labelClass}>
        {t("form.model")}
        <input
          value={draft.model}
          onChange={(e) => set("model", e.target.value)}
          autoCapitalize="off"
          spellCheck={false}
          className={fieldClass}
          {...invalid("model")}
        />
        {error("model")}
      </label>
      <label className={labelClass}>
        {t("form.cap")}
        <input
          value={draft.dailyCap}
          onChange={(e) => set("dailyCap", e.target.value)}
          inputMode="decimal"
          placeholder="R$ 5"
          className={fieldClass}
          {...invalid("dailyCap")}
        />
        {error("dailyCap")}
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" className="min-h-11" onClick={runTest}>
          {t("form.test")}
        </Button>
        <Button type="submit" className="min-h-11">
          {t("form.save")}
        </Button>
      </div>
      {test && (
        <p
          role="status"
          data-testid="connection-test"
          className={cn("text-[12.5px]", test.result.kind === "ok" ? "text-success" : "text-destructive")}
        >
          {test.result.kind === "ok"
            ? t("form.testOk", { ms: test.result.latencyMs })
            : t(`form.testFailed.${test.result.reason ?? "urlInvalid"}`)}
        </p>
      )}
      <p className="text-xs text-muted-foreground">{t("form.note")}</p>
    </form>
  );
}
