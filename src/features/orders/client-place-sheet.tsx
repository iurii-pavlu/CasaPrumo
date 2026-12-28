"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import type { AccessStatus } from "@/demo/types";
import { parsePoint, pointText } from "@/lib/geo";
import { cn } from "@/lib/utils";
import {
  accessStatuses,
  mapsSearchUrl,
  parsePlaceForm,
  PLACE_MAX,
  placeTextFields,
  type ClientPlace,
  type PlaceErrors,
  type PlaceForm,
} from "./client-place";

/** What came of a save: done, wrong fields, or a refusal in words. */
export type SavePlaceOutcome =
  { ok: true } | { ok: false; errors: PlaceErrors } | { ok: false; errors: null; message: string };

interface Props {
  name: string;
  place: ClientPlace;
  /** The client's city in Portuguese, for the search on Google Maps. */
  city: string;
  onSave: (place: ClientPlace) => Promise<SavePlaceOutcome>;
  onClose: () => void;
}

const formOf = (place: ClientPlace): PlaceForm => ({
  address: place.address ?? "",
  condo: place.condo ?? "",
  district: place.district ?? "",
  accessStatus: place.accessStatus,
  point: place.point ? pointText(place.point) : "",
});

const inputClass = "min-h-11 rounded-md border border-input bg-card px-2 text-base";

/**
 * «Адрес клиента» (MAP-1): street, building and flat, district, the building's
 * access and the point on the map. Mount with a `key` per client, so the
 * fields start from that client.
 */
export function ClientPlaceSheet({ name, place, city, onSave, onClose }: Props) {
  const t = useTranslations("orders.clientPlace");
  const tAccess = useTranslations("orders.access");
  const opened = formOf(place);
  const [form, setForm] = useState<PlaceForm>(opened);
  const [errors, setErrors] = useState<PlaceErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Another street is another point: a change of the street takes the old point off, once. */
  const [oldPoint, setOldPoint] = useState<"there" | "dropped" | "kept">("there");

  const change = (field: "address" | "condo" | "district" | "point", value: string) => {
    if (field === "address" && oldPoint === "there" && opened.point && form.point === opened.point) {
      setForm({ ...form, address: value, point: "" });
      setOldPoint("dropped");
      return;
    }
    if (field === "point") setOldPoint("kept");
    setForm({ ...form, [field]: value });
  };

  const save = async () => {
    setFailure(null);
    const parsed = parsePlaceForm(form);
    setErrors(parsed.ok ? {} : parsed.errors);
    if (!parsed.ok) return;
    setBusy(true);
    const outcome = await onSave(parsed.value);
    setBusy(false);
    if (outcome.ok) return;
    if (outcome.errors) setErrors(outcome.errors);
    else setFailure(outcome.message);
  };

  const point = parsePoint(form.point);
  const search = mapsSearchUrl(
    {
      address: form.address,
      condo: form.condo,
      district: form.district,
      point: point.ok ? point.point : null,
    },
    city,
  );

  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("title", { name })}
      description={t("description")}
    >
      <form
        className="flex flex-col gap-4"
        data-testid="client-place-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void save();
        }}
      >
        {placeTextFields.map((field) => (
          <label key={field} className="flex flex-col gap-1 text-sm">
            {t(`fields.${field}`)}
            <input
              type="text"
              autoComplete="off"
              value={form[field]}
              onChange={(e) => change(field, e.target.value)}
              placeholder={t(`placeholders.${field}`)}
              maxLength={PLACE_MAX[field] + 40}
              aria-invalid={errors[field] !== undefined}
              aria-describedby={errors[field] ? `client-place-${field}-error` : undefined}
              className={inputClass}
            />
            {errors[field] && (
              <span id={`client-place-${field}-error`} className="text-xs text-destructive">
                {t("errors.long", { max: PLACE_MAX[field] })}
              </span>
            )}
          </label>
        ))}

        <fieldset className="flex flex-col gap-1.5 text-sm">
          <legend className="mb-1">{t("fields.accessStatus")}</legend>
          <div className="flex flex-wrap gap-2">
            {[null, ...accessStatuses].map((status: AccessStatus | null) => (
              <label
                key={status ?? "unknown"}
                className={cn(
                  "flex min-h-11 cursor-pointer items-center rounded-md border px-3 has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50",
                  form.accessStatus === status
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-input bg-card",
                )}
              >
                <input
                  type="radio"
                  name="client-access"
                  className="sr-only"
                  checked={form.accessStatus === status}
                  onChange={() => setForm({ ...form, accessStatus: status })}
                />
                {status ? tAccess(status) : t("accessUnknown")}
              </label>
            ))}
          </div>
        </fieldset>

        <div className="flex flex-col gap-1 text-sm">
          <label className="flex flex-col gap-1">
            {t("fields.point")}
            <input
              type="text"
              autoComplete="off"
              value={form.point}
              onChange={(e) => change("point", e.target.value)}
              placeholder="-26.9189, -49.0661"
              maxLength={2000}
              aria-invalid={errors.point !== undefined}
              aria-describedby={errors.point ? "client-place-point-error" : "client-place-point-hint"}
              className={cn(inputClass, "tabular-nums")}
            />
          </label>
          {errors.point && (
            <span id="client-place-point-error" className="text-xs text-destructive">
              {t(`errors.point.${errors.point}`)}
            </span>
          )}
          {oldPoint === "dropped" && (
            <span className="text-xs text-ink-soft" role="status" data-testid="point-dropped">
              {t("pointDropped")}{" "}
              <button
                type="button"
                className="min-h-11 font-medium text-primary underline-offset-2 hover:underline"
                onClick={() => change("point", opened.point)}
              >
                {t("pointKeep")}
              </button>
            </span>
          )}
          <span id="client-place-point-hint" className="text-xs text-muted-foreground">
            {t("pointHint")}
          </span>
          {search && (
            <a
              className="inline-flex min-h-11 items-center self-start text-xs font-medium text-primary underline-offset-2 hover:underline"
              href={search}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t(point.ok && point.point ? "checkPoint" : "findPoint")}
            </a>
          )}
        </div>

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
