"use client";

import { createContext, useCallback, useContext, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { parseTyped, type MeasurementField, type MeasurementTemplates } from "@/lib/measurements";
import type { InstallerData } from "./data";
import { saveMeasurementAction } from "./measure-actions";
import { saveOnDevice, withSet, type PhoneMeasurementSet, type TypedValue } from "./measure-form";
import { PHOTO_ERRORS, type PhotoErrorCode } from "./workday-context";

/** Codes the services answer, each with its message under `measurements.phone.errors`. */
const REFUSALS = [
  "INVALID_INPUT",
  "NOT_STARTED",
  "ALREADY_FINISHED",
  "SET_NOT_FOUND",
  "FIELD_NOT_FOUND",
  "UNKNOWN_FIELD",
  "TOO_MANY_SETS",
  "TOO_MANY_PHOTOS",
  "JOB_NOT_FOUND",
  "ORDER_NOT_READY",
  "ORDER_CLOSED",
] as const;
type Refusal = (typeof REFUSALS)[number];
/** The job leaves the screen after these, with its form, so the reason is also a passing message. */
const CLOSES: ReadonlySet<string> = new Set(["JOB_NOT_FOUND", "ORDER_CLOSED", "ALREADY_FINISHED"]);
const isRefusal = (code: string): code is Refusal => (REFUSALS as readonly string[]).includes(code);

/** Saved, with the set as stored; or not, with what to tell the person. */
export type SaveResult = { ok: true; set: PhoneMeasurementSet } | { ok: false; message: string };

interface MeasurementsContextValue {
  templates: MeasurementTemplates;
  setsOf: (jobId: string) => readonly PhoneMeasurementSet[];
  save: (jobId: string, field: MeasurementField, value: TypedValue) => Promise<SaveResult>;
  /** Null in the demo, which stores no photos. */
  addPhoto:
    ((jobId: string, target: { setId: string; field: string }, file: File) => Promise<SaveResult>) | null;
}

const MeasurementsContext = createContext<MeasurementsContextValue | null>(null);

/**
 * What was measured on today's orders (C-08), for every tab of the phone app. With the database
 * each value goes to the server and the screen shows the set as stored; the demo keeps it here.
 */
export function MeasurementsProvider({ data, children }: { data: InstallerData; children: React.ReactNode }) {
  const t = useTranslations("measurements.phone.errors");
  const tPhotos = useTranslations("installer.photos.errors");
  const router = useRouter();
  const [sets, setSets] = useState(data.measurements.byJob);
  // Fresh data from the server (a reload, a refused step): what is stored there counts.
  const [seen, setSeen] = useState(data);
  if (seen !== data) {
    setSeen(data);
    setSets(data.measurements.byJob);
  }

  const keep = useCallback((jobId: string, set: PhoneMeasurementSet): SaveResult => {
    setSets((all) => ({ ...all, [jobId]: withSet(all[jobId] ?? [], set) }));
    return { ok: true, set };
  }, []);

  const save = useCallback(
    async (jobId: string, field: MeasurementField, value: TypedValue): Promise<SaveResult> => {
      if (data.source === "demo") {
        const parsed = parseTyped(value.typed, value.unit);
        if (!parsed.ok) return { ok: false, message: t("INVALID_INPUT") };
        const now = new Date().toISOString();
        const { valueMm, unit } = parsed;
        return keep(jobId, saveOnDevice(sets[jobId] ?? [], field, { ...value, valueMm, unit }, jobId, now));
      }
      try {
        const answer = await saveMeasurementAction(jobId, value);
        if (answer.status === "ok") return keep(jobId, answer.set);
        if (answer.status === "signed_out") {
          router.push("/login");
          return { ok: false, message: t("signedOut") };
        }
        // The screen may be behind the server (another phone, a changed template): read the day again.
        router.refresh();
        if (answer.status === "forbidden") return { ok: false, message: t("forbidden") };
        const code = answer.status === "refused" ? answer.code : "";
        const message = t(isRefusal(code) ? code : "failed");
        if (CLOSES.has(code)) toast.error(message);
        return { ok: false, message };
      } catch {
        return { ok: false, message: t("offline") };
      }
    },
    [data.source, keep, router, sets, t],
  );

  const addPhoto = useCallback(
    async (jobId: string, target: { setId: string; field: string }, file: File): Promise<SaveResult> => {
      const form = new FormData();
      form.set("setId", target.setId);
      form.set("field", target.field);
      form.set("file", file);
      try {
        const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/measurements/photos`, {
          method: "POST",
          body: form,
        });
        if (response.status === 401) {
          router.push("/login");
          return { ok: false, message: t("signedOut") };
        }
        const body = (await response.json().catch(() => null)) as {
          set?: PhoneMeasurementSet;
          error?: { code?: string };
        } | null;
        if (response.ok && body?.set) return keep(jobId, body.set);
        const code = body?.error?.code ?? "";
        if (isRefusal(code)) return { ok: false, message: t(code) };
        if (PHOTO_ERRORS.has(code))
          return { ok: false, message: tPhotos(code as PhotoErrorCode, { name: file.name }) };
        return { ok: false, message: t("photoFailed") };
      } catch {
        return { ok: false, message: t("offline") };
      }
    },
    [keep, router, t, tPhotos],
  );

  const setsOf = useCallback((jobId: string) => sets[jobId] ?? [], [sets]);

  return (
    <MeasurementsContext
      value={{
        templates: data.measurements.templates,
        setsOf,
        save,
        addPhoto: data.source === "db" ? addPhoto : null,
      }}
    >
      {children}
    </MeasurementsContext>
  );
}

export function useMeasurements(): MeasurementsContextValue {
  const ctx = useContext(MeasurementsContext);
  if (!ctx) throw new Error("useMeasurements must be used inside MeasurementsProvider");
  return ctx;
}
