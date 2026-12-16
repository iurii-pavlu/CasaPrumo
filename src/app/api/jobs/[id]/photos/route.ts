import { NextResponse, type NextRequest } from "next/server";
import { apiError, isCrossSite, routeActor } from "@/server/access";
import { AccessDenied, authorize } from "@/server/access/guard";
import { auditContextFromRequest } from "@/server/audit/context";
import { errorLabel } from "@/server/auth";
import { fileStorage } from "@/server/files";
import { ImageError, prepareImage } from "@/server/files/images";
import { readCappedForm, UploadError } from "@/server/files/upload";
import { JobFlowError } from "@/server/installer/errors";
import { addJobPhoto, isPhotoKind } from "@/server/installer/photos";
import { appDb, dataSource } from "@/server/repositories";

/**
 * POST /api/jobs/<job id>/photos (B-21b, docs/BACKEND.md §4.4, §10): one photo
 * of the installer's own job from the phone, as multipart/form-data with
 * `kind` (`before` | `after`) and `file` (JPEG, PNG, WebP or HEIF, ≤ 15 MB).
 * The picture is made safe first (WebP, ≤ 2000 px, EXIF and GPS dropped),
 * then stored with its journal entry. Answers `{ job }` as stored, or the
 * errors of BACKEND §6. A request started by another site is refused (§14).
 */
export async function POST(request: NextRequest, { params }: RouteContext<"/api/jobs/[id]/photos">) {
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
    return apiError(403, "FORBIDDEN", "Only installers add job photos.");

  const storage = fileStorage();
  if (!storage) return apiError(503, "FILE_STORAGE_OFF", "File storage is not set up (S3_* in .env).");

  const { id } = await params;
  let form: FormData;
  try {
    form = await readCappedForm(request);
  } catch (error) {
    if (!(error instanceof UploadError)) throw error;
    return error.code === "TOO_LARGE"
      ? apiError(413, "TOO_LARGE", "The photo is over 15 MB.")
      : apiError(400, "BAD_FORM", error.message);
  }
  const kind = form.get("kind");
  const file = form.get("file");
  if (!isPhotoKind(kind) || !(file instanceof File) || id.length > 64)
    return apiError(400, "INVALID_INPUT", "Send kind (before or after) and one file.");

  let image;
  try {
    image = await prepareImage(new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    if (!(error instanceof ImageError)) throw error;
    return apiError(error.code === "TOO_LARGE" ? 413 : 415, error.code, error.message);
  }

  try {
    const added = await addJobPhoto(
      await appDb(),
      storage,
      auditContextFromRequest(request.headers, routeActor(viewer), "phone"),
      { personId: viewer.personId },
      id,
      kind,
      image,
    );
    return NextResponse.json(
      { job: added.job, fileId: added.fileId },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof JobFlowError && error.code !== "SETTINGS_INVALID")
      return apiError(error.status, error.code, error.message);
    console.error("[installer] photo upload failed:", errorLabel(error));
    return apiError(500, "FAILED", "The photo was not saved.");
  }
}
