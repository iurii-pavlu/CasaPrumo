"use server";

/**
 * Server actions of the installer phone app (B-21a, docs/BACKEND.md §4.4):
 * Start, a checklist tick, a photo after the work and Finish. The server
 * decides and stores each step (times from its clock, the person from the
 * session, the job checked as their own) and answers with the job as stored;
 * the screen shows that answer. In the demo the action answers "demo" and the
 * screen keeps the Phase A steps on the device.
 */
import { headers } from "next/headers";
import { auditContextFromRequest } from "@/server/audit";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { errorLabel } from "@/server/auth";
import { JobFlowError, type JobFlowErrorCode } from "@/server/installer/errors";
import { jobCommandInput, runJobCommand } from "@/server/installer/service";
import { appDb, dataSource } from "@/server/repositories";
import type { JobProgress } from "./job-flow";

export type JobActionResponse =
  | { status: "ok"; job: JobProgress & { id: string } }
  | { status: "refused"; code: JobFlowErrorCode }
  | { status: "demo" | "signed_out" | "forbidden" | "error" };

/** Runs one step of the person's job. `command` comes from the browser: it is validated here. */
export async function jobAction(jobId: unknown, command: unknown): Promise<JobActionResponse> {
  if (dataSource() !== "db") return { status: "demo" };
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

  const input = jobCommandInput.safeParse(command);
  if (typeof jobId !== "string" || jobId.length > 64 || !input.success)
    return { status: "refused", code: "INVALID_INPUT" };

  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer), "phone");
    const result = await runJobCommand(
      db,
      context,
      { role: viewer.role, personId: viewer.personId },
      jobId,
      input.data,
    );
    return { status: "ok", job: result.job };
  } catch (error) {
    if (error instanceof JobFlowError) {
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      if (error.code !== "SETTINGS_INVALID") return { status: "refused", code: error.code };
    }
    console.error("[installer] job action failed:", errorLabel(error));
    return { status: "error" };
  }
}
