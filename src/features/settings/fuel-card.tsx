"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { fuelTypes, type FuelType } from "@/lib/fuel";
import { saveFuelSettingsAction } from "./fuel-actions";
import {
  fuelDraftFrom,
  nextVehicleId,
  parseFuelDraft,
  type FuelDraft,
  type FuelErrors,
  type FuelSettingsData,
  type VehicleDraft,
} from "./fuel-logic";

const fieldClass =
  "min-h-11 w-full rounded-md border border-input bg-card px-2.5 text-base text-ink tabular-nums md:min-h-9 md:text-[13.5px] aria-invalid:border-destructive";
const labelClass = "flex flex-col gap-1.5 text-[12.5px] font-semibold text-ink-soft";

/**
 * Settings → Компания → «Топливо и машины» (B-49b, owner, database only):
 * where distances are measured from, the litre price of each fuel, each
 * installer's car and consumption, and how trips and cars are counted.
 */
export function FuelCard({ data }: { data: FuelSettingsData }) {
  const t = useTranslations("companySettings.fuel");
  const router = useRouter();
  const [draft, setDraft] = useState<FuelDraft>(() => fuelDraftFrom(data.settings));
  const [errors, setErrors] = useState<FuelErrors>({});
  const [pending, start] = useTransition();

  const setVehicle = (i: number, patch: Partial<VehicleDraft>) =>
    setDraft((d) => ({ ...d, vehicles: d.vehicles.map((v, j) => (j === i ? { ...v, ...patch } : v)) }));
  const error = (key: string) =>
    errors[key] ? (
      <span id={`fuel-${key}-error`} className="text-[12.5px] font-normal text-destructive">
        {t(`errors.${errors[key]}`)}
      </span>
    ) : null;
  const invalid = (key: string) => ({
    "aria-invalid": errors[key] ? true : undefined,
    "aria-describedby": errors[key] ? `fuel-${key}-error` : undefined,
  });

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = parseFuelDraft(draft);
    if ("errors" in parsed) {
      setErrors(parsed.errors);
      return;
    }
    setErrors({});
    start(async () => {
      const result = await saveFuelSettingsAction(draft);
      if (result.status === "ok") {
        toast.success(t("saved"));
        router.refresh();
      } else if (result.status === "invalid") {
        setErrors(result.errors);
        if (Object.keys(result.errors).length === 0) toast.error(t("checkCars"));
      } else if (result.status === "unchanged") toast(t("unchanged"));
      else if (result.status === "demo") toast(t("demo"));
      else
        toast.error(
          t(result.status === "forbidden" || result.status === "signed_out" ? "forbidden" : "failed"),
        );
    });
  };

  return (
    <Card className="gap-4 p-4" data-testid="company-fuel">
      <div className="flex flex-col gap-1">
        <CardLabel>{t("title")}</CardLabel>
        <p className="text-[12.5px] text-ink-soft">{t("note")}</p>
        {!data.saved && <p className="text-[12.5px] text-warning">{t("notSaved")}</p>}
      </div>
      <form className="flex flex-col gap-4" onSubmit={save} noValidate>
        <label className={labelClass}>
          {t("origin")}
          <input
            className={fieldClass}
            value={draft.origin}
            onChange={(e) => setDraft((d) => ({ ...d, origin: e.target.value }))}
            {...invalid("origin")}
          />
          {error("origin")}
        </label>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-[12.5px] font-semibold text-ink-soft">{t("litreTitle")}</legend>
          <div className="grid grid-cols-2 gap-3">
            {fuelTypes.map((f) => (
              <label key={f} className={labelClass}>
                {t(`fuels.${f}`)}
                <span className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">R$</span>
                  <input
                    className={fieldClass}
                    inputMode="decimal"
                    value={draft.litre[f]}
                    onChange={(e) => setDraft((d) => ({ ...d, litre: { ...d.litre, [f]: e.target.value } }))}
                    {...invalid(`litre.${f}`)}
                  />
                </span>
                {error(`litre.${f}`)}
              </label>
            ))}
          </div>
          <span className="text-xs text-muted-foreground">{t("litreHint")}</span>
        </fieldset>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-[12.5px] font-semibold text-ink-soft">{t("cars")}</legend>
          {draft.vehicles.length === 0 && <p className="text-[12.5px] text-ink-soft">{t("noCars")}</p>}
          {draft.vehicles.map((v, i) => (
            <div
              key={v.id}
              className="grid grid-cols-2 gap-2 rounded-lg border border-border p-2.5 md:grid-cols-4"
              data-testid="fuel-car"
            >
              <label className={labelClass}>
                {t("carName")}
                <input
                  className={fieldClass}
                  value={v.name}
                  onChange={(e) => setVehicle(i, { name: e.target.value })}
                  {...invalid(`vehicles.${i}.name`)}
                />
                {error(`vehicles.${i}.name`)}
              </label>
              <label className={labelClass}>
                {t("carFuel")}
                <select
                  className={fieldClass}
                  value={v.fuel}
                  onChange={(e) => setVehicle(i, { fuel: e.target.value as FuelType })}
                >
                  {fuelTypes.map((f) => (
                    <option key={f} value={f}>
                      {t(`fuels.${f}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label className={labelClass}>
                {t("carKm")}
                <input
                  className={fieldClass}
                  inputMode="decimal"
                  value={v.kmPerLitre}
                  onChange={(e) => setVehicle(i, { kmPerLitre: e.target.value })}
                  {...invalid(`vehicles.${i}.kmPerLitre`)}
                />
                {error(`vehicles.${i}.kmPerLitre`)}
              </label>
              <label className={labelClass}>
                {t("carInstaller")}
                <select
                  className={fieldClass}
                  value={v.userId}
                  onChange={(e) => setVehicle(i, { userId: e.target.value })}
                  {...invalid(`vehicles.${i}.userId`)}
                >
                  <option value="">{t("nobody")}</option>
                  {data.installers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                {error(`vehicles.${i}.userId`)}
              </label>
              <Button
                type="button"
                variant="ghost"
                className="col-span-2 justify-self-start text-destructive hover:text-destructive md:col-span-4"
                onClick={() => setDraft((d) => ({ ...d, vehicles: d.vehicles.filter((_, j) => j !== i) }))}
              >
                {t("removeCar", { name: v.name || t("carName") })}
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            className="self-start"
            onClick={() =>
              setDraft((d) => ({
                ...d,
                vehicles: [
                  ...d.vehicles,
                  {
                    id: nextVehicleId(d.vehicles),
                    name: "",
                    fuel: "gasolina_comum",
                    kmPerLitre: "",
                    userId: "",
                  },
                ],
              }))
            }
          >
            {t("addCar")}
          </Button>
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-[12.5px] font-semibold text-ink-soft">{t("policyTitle")}</legend>
          <select
            className={fieldClass}
            aria-label={t("policyTitle")}
            value={draft.policy.trips}
            onChange={(e) =>
              setDraft((d) => ({
                ...d,
                policy: { ...d.policy, trips: e.target.value as "per_order" | "per_visit" },
              }))
            }
          >
            <option value="per_order">{t("tripsPerOrder")}</option>
            <option value="per_visit">{t("tripsPerVisit")}</option>
          </select>
          <select
            className={fieldClass}
            aria-label={t("cars")}
            value={draft.policy.cars}
            onChange={(e) =>
              setDraft((d) => ({ ...d, policy: { ...d.policy, cars: e.target.value as "lead" | "each" } }))
            }
          >
            <option value="lead">{t("carsLead")}</option>
            <option value="each">{t("carsEach")}</option>
          </select>
        </fieldset>

        <Button type="submit" className="self-start" disabled={pending}>
          {t("save")}
        </Button>
      </form>
    </Card>
  );
}
