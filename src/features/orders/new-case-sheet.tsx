"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import type { CaseType } from "@/demo/cases";
import { openCaseAction, type CaseActionResult } from "./case-actions";
import { CASE_TEXT_MAX, caseTypes, parseOpenCase, type CaseErrors } from "./case-form";

const fieldClass = "min-h-11 rounded-md border border-input bg-card px-2 text-base";

export interface OpenedCase {
  orderNumber: string;
  type: CaseType;
  description: string;
  /** From the server; absent in the demo. */
  saved?: Extract<CaseActionResult, { status: "ok" }>["saved"];
}

interface Props {
  /** Orders a case can be opened on: «#0142 · Ana». */
  options: readonly { number: string; label: string }[];
  onClose: () => void;
  onOpened: (opened: OpenedCase) => void;
}

/**
 * «+ Кейс» (B-20): a complaint or a warranty claim on an order whose work was
 * done. The answer time follows the type (24 h / 72 h, a setting); with the
 * database the server checks the order and journals the case.
 */
export function NewCaseSheet({ options, onClose, onOpened }: Props) {
  const t = useTranslations("orders.cases");
  const [orderNumber, setOrderNumber] = useState(options[0]?.number ?? "");
  const [type, setType] = useState<CaseType>("complaint");
  const [description, setDescription] = useState("");
  const [errors, setErrors] = useState<CaseErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setFailure(null);
    const parsed = parseOpenCase({ type, description });
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    setErrors({});
    setBusy(true);
    let result: CaseActionResult;
    try {
      result = await openCaseAction(orderNumber, { type, description });
    } catch {
      result = { status: "error" };
    }
    setBusy(false);
    if (result.status === "ok" || result.status === "demo")
      onOpened({
        orderNumber,
        type,
        description: parsed.value.description,
        ...(result.status === "ok" && { saved: result.saved }),
      });
    else if (result.status === "invalid") setErrors(result.errors);
    else setFailure(t(`errors.${result.status}`));
  };

  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("new.title")}
      description={t("new.description")}
    >
      <form
        className="flex flex-col gap-4"
        data-testid="new-case-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t("new.order")}
          <select value={orderNumber} onChange={(e) => setOrderNumber(e.target.value)} className={fieldClass}>
            {options.map((o) => (
              <option key={o.number} value={o.number}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="flex flex-col gap-1 text-sm">
          <legend className="mb-1">{t("new.type")}</legend>
          <div className="flex flex-wrap gap-2">
            {caseTypes.map((k) => (
              <label
                key={k}
                className="flex min-h-11 items-center gap-2 rounded-md border border-input px-3 has-[:checked]:border-primary"
              >
                <input
                  type="radio"
                  name="case-type"
                  value={k}
                  checked={type === k}
                  onChange={() => setType(k)}
                />
                {t(`new.types.${k}`)}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex flex-col gap-1 text-sm">
          {t("new.what")}
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("new.whatPlaceholder")}
            maxLength={CASE_TEXT_MAX}
            rows={3}
            aria-invalid={errors.description !== undefined}
            className="rounded-md border border-input bg-card p-2 text-base"
          />
          {errors.description && (
            <span className="text-xs text-destructive">{t(`errors.${errors.description}`)}</span>
          )}
        </label>
        {failure && (
          <p className="text-sm text-destructive" role="alert">
            {failure}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" size="touch" className="flex-1" disabled={busy || options.length === 0}>
            {t("new.save")}
          </Button>
          <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={busy}>
            {t("sheet.cancel")}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
