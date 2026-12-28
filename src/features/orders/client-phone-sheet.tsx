"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { parsePhone, type PhoneError } from "./new-lead";

/** What came of a save: done, a wrong number, or a refusal in words. */
export type SavePhoneOutcome =
  { ok: true } | { ok: false; field: PhoneError } | { ok: false; field: null; message: string };

interface Props {
  name: string;
  /** The current phone, masked: the full one never reaches the browser. */
  phoneMasked: string;
  onSave: (phone: string) => Promise<SavePhoneOutcome>;
  onClose: () => void;
}

/**
 * «Изменить телефон» (C-29): the client's new number, with the lead form's
 * rules. Mount with a `key` per client, so the field starts empty.
 */
export function ClientPhoneSheet({ name, phoneMasked, onSave, onClose }: Props) {
  const t = useTranslations("orders.clientPhone");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<PhoneError | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setFailure(null);
    const parsed = parsePhone(phone);
    setError(parsed.ok ? null : parsed.error);
    if (!parsed.ok) return;
    setBusy(true);
    const outcome = await onSave(phone);
    setBusy(false);
    if (outcome.ok) return;
    if (outcome.field) setError(outcome.field);
    else setFailure(outcome.message);
  };

  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("title", { name })}
      description={t("current", { phone: phoneMasked })}
    >
      <form
        className="flex flex-col gap-4"
        data-testid="client-phone-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void save();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t("label")}
          <input
            type="tel"
            inputMode="tel"
            autoComplete="off"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="(47) 9····-····"
            maxLength={40}
            aria-invalid={error !== null}
            aria-describedby={error ? "client-phone-error" : undefined}
            className="min-h-11 rounded-md border border-input bg-card px-2 text-base tabular-nums"
          />
          {error && (
            <span id="client-phone-error" className="text-xs text-destructive">
              {t(`errors.${error}`)}
            </span>
          )}
        </label>
        <p className="text-xs text-muted-foreground">{t("note")}</p>
        {failure && (
          <p className="text-sm text-destructive" role="alert">
            {failure}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" size="touch" className="flex-1" disabled={busy}>
            {t("save")}
          </Button>
          <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={busy}>
            {t("cancel")}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
