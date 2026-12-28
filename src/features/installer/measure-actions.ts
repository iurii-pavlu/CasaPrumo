"use server";

/**
 * Saving one measured value from the phone (C-08, docs/BACKEND.md §4.4). The phone sends the text
 * as it was typed (by hand or by the tape) and the unit; the millimetres are made here by the rule
 * the phone previewed them with (`parseTyped`), and the answer is the set as stored.
 * `saveMeasurements` then checks the person, their job and the visit's state.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { MAX_TYPED, measurementJobTypes, measurementUnits, parseTyped } from "@/lib/measurements";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { JobFlowError, type JobFlowErrorCode } from "@/server/installer/errors";
import { MeasurementError, type MeasurementErrorCode } from "@/server/measurements/errors";
import { saveMeasurements } from "@/server/measurements/service";
import { appDb, dataSource } from "@/server/repositories";
import type { PhoneMeasurementSet, TypedValue } from "./measure-form";

export type MeasureResponse =
  | { status: "ok"; set: PhoneMeasurementSet }
  | { status: "refused"; code: MeasurementErrorCode | JobFlowErrorCode }
  | { status: "signed_out" | "forbidden" | "error" };

// Bounded here; the service checks each part again against the job and the template.
const typedValue = z
  .object({
    setId: z.string().max(64),
    jobType: z.enum(measurementJobTypes),
    place: z.string().max(200),
    field: z.string().max(64),
    typed: z.string().max(MAX_TYPED),
    unit: z.enum(measurementUnits),
    note: z.string().max(2000),
  })
  .strict();

/** `value` comes from the browser: it is validated here. */
export async function saveMeasurementAction(jobId: string, value: TypedValue): Promise<MeasureResponse> {
  // The demo keeps its measurements on the device and never asks the server.
  if (dataSource() !== "db") return { status: "error" };
  let viewer;
  try {
    viewer = await authorize({ installerApp: true });
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return { status: "signed_out" };
  if (viewer.role !== "installer" && viewer.role !== "owner") return { status: "forbidden" };

  const input = typedValue.safeParse(value);
  if (typeof jobId !== "string" || jobId.length > 64 || !input.success)
    return { status: "refused", code: "INVALID_INPUT" };
  const { setId, jobType, place, field, note } = input.data;
  const parsed = parseTyped(input.data.typed, input.data.unit);
  if (!parsed.ok) return { status: "refused", code: "INVALID_INPUT" };

  try {
    const set = await saveMeasurements(
      await appDb(),
      auditContextFromRequest(await headers(), routeActor(viewer), "phone"),
      { personId: viewer.personId },
      jobId,
      { setId, jobType, place, values: [{ field, valueMm: parsed.valueMm, unit: parsed.unit, note }] },
    );
    return { status: "ok", set: { ...set, mine: true } };
  } catch (error) {
    if (error instanceof JobFlowError && error.code === "FORBIDDEN") return { status: "forbidden" };
    if (error instanceof JobFlowError || error instanceof MeasurementError)
      return { status: "refused", code: error.code };
    console.error("[installer] measurement save failed:", errorLabel(error));
    return { status: "error" };
  }
}
