import { NextResponse, type NextRequest } from "next/server";
import type { PhoneMeasurementSet } from "@/features/installer/measure-form";
import { MEASUREMENT_LIMITS } from "@/lib/measurements";
import { apiError, isCrossSite, routeActor } from "@/server/access";
import { AccessDenied, authorize } from "@/server/access/guard";
import { auditContextFromRequest } from "@/server/audit/context";
import { errorLabel } from "@/server/auth";
import { JobFlowError } from "@/server/installer/errors";
import { receivePhoto } from "@/server/installer/photo-upload";
import { MeasurementError } from "@/server/measurements/errors";
import { addMeasurementPhoto } from "@/server/measurements/service";
import { appDb, dataSource } from "@/server/repositories";

/**
 * POST /api/jobs/<job id>/measurements/photos (C-08, docs/BACKEND.md §4.4, §10): the photo of one
 * saved value of the installer's own set, as multipart/form-data with `setId`, `field` and `file`.
 * The same gate, size cap and clean-up as job photos. Answers `{ set }` as stored, or the errors of
 * BACKEND §6.
 */
export async function POST(
  request: NextRequest,
  { params }: RouteContext<"/api/jobs/[id]/measurements/photos">,
) {
  if (isCrossSite(request)) return apiError(403, "CROSS_SITE", "Uploads start from the app itself.");
  if (dataSource() !== "db") return apiError(404, "DEMO", "The demo keeps photos on the phone only.");
  let viewer;
  try {
    viewer = await authorize({ installerApp: true });
  } catch (error) {
    if (!(error instanceof AccessDenied)) throw error;
    return error.status === 401
      ? apiError(401, "SIGNED_OUT", "Sign in first.")
      : apiError(403, "FORBIDDEN", "This role may not do this.");
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return apiError(401, "SIGNED_OUT", "Sign in first.");
  if (viewer.role !== "installer" && viewer.role !== "owner")
    return apiError(403, "FORBIDDEN", "Only installers add measurement photos.");

  const { id } = await params;
  const upload = await receivePhoto(
    request,
    (form) => {
      const setId = form.get("setId");
      const field = form.get("field");
      return typeof setId === "string" &&
        setId.length <= 64 &&
        typeof field === "string" &&
        field.length <= MEASUREMENT_LIMITS.maxKey &&
        id.length <= 64
        ? { setId, field }
        : null;
    },
    "Send setId, field and one file.",
  );
  if (upload.refused) return upload.refused;
  const { storage, target, image } = upload;

  try {
    const { set } = await addMeasurementPhoto(
      await appDb(),
      storage,
      auditContextFromRequest(request.headers, routeActor(viewer), "phone"),
      { personId: viewer.personId },
      id,
      target,
      image,
    );
    const shown: PhoneMeasurementSet = { ...set, mine: true };
    return NextResponse.json({ set: shown }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof JobFlowError || error instanceof MeasurementError)
      return apiError(error.status, error.code, error.message);
    console.error("[installer] measurement photo upload failed:", errorLabel(error));
    return apiError(500, "FAILED", "The photo was not saved.");
  }
}
