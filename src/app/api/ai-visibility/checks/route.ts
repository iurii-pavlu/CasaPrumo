import { NextResponse, type NextRequest } from "next/server";
import type { AiCheckForm } from "@/lib/ai-visibility";
import { apiError, isCrossSite, routeActor } from "@/server/access";
import { AccessDenied, authorize } from "@/server/access/guard";
import { recordCheck } from "@/server/ai-visibility/checks";
import { AiVisibilityError } from "@/server/ai-visibility/shared";
import { withAudit } from "@/server/audit";
import { auditContextFromRequest } from "@/server/audit/context";
import { errorLabel } from "@/server/auth";
import { fileStorage } from "@/server/files";
import { ImageError, prepareImage } from "@/server/files/images";
import { readCappedForm, UploadError } from "@/server/files/upload";
import { appDb, dataSource } from "@/server/repositories";

const FIELDS = ["promptId", "engine", "mentioned", "position", "competitors", "excerpt"] as const;

/**
 * POST /api/ai-visibility/checks (C-21, docs/BACKEND.md §22): one answer of an AI assistant seen on
 * the phone, as multipart/form-data with the fields of `AiCheckForm` and, if there is one, `file`
 * (a screenshot: JPEG, PNG, WebP or HEIF, ≤ 15 MB; stored as WebP without EXIF or GPS). Whoever may
 * edit Marketing. Answers `{ id }`, or the errors of BACKEND §6; `INVALID` carries the wrong fields.
 */
export async function POST(request: NextRequest) {
  if (isCrossSite(request)) return apiError(403, "CROSS_SITE", "Uploads start from the app itself.");
  if (dataSource() !== "db") return apiError(404, "DEMO", "The demo keeps no checks.");
  let viewer;
  try {
    viewer = await authorize("marketing", "edit");
  } catch (error) {
    if (!(error instanceof AccessDenied)) throw error;
    return error.status === 401
      ? apiError(401, "SIGNED_OUT", "Sign in first.")
      : apiError(403, "FORBIDDEN", "This role may not record a check.");
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return apiError(401, "SIGNED_OUT", "Sign in first.");

  let form: FormData;
  try {
    form = await readCappedForm(request);
  } catch (error) {
    if (!(error instanceof UploadError)) throw error;
    return error.code === "TOO_LARGE"
      ? apiError(413, "TOO_LARGE", "The file is over 15 MB.")
      : apiError(400, "BAD_FORM", error.message);
  }
  const input = {} as AiCheckForm;
  for (const name of FIELDS) {
    const value = form.get(name) ?? "";
    if (typeof value !== "string" || value.length > 4000)
      return apiError(400, "INVALID_INPUT", "Send the fields of the check form.");
    input[name] = value;
  }

  const file = form.get("file");
  let screenshot = null;
  if (file instanceof File && file.size > 0) {
    const storage = fileStorage();
    if (!storage) return apiError(503, "FILE_STORAGE_OFF", "File storage is not set up (S3_* in .env).");
    try {
      screenshot = { storage, image: await prepareImage(new Uint8Array(await file.arrayBuffer())) };
    } catch (error) {
      if (!(error instanceof ImageError)) throw error;
      return apiError(error.code === "TOO_LARGE" ? 413 : 415, error.code, "Send a picture.");
    }
  }

  try {
    const id = await withAudit(
      await appDb(),
      auditContextFromRequest(request.headers, routeActor(viewer)),
      (tx, audit) => recordCheck(tx, audit, viewer.personId, input, screenshot),
    );
    return NextResponse.json({ id }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof AiVisibilityError) {
      if (error.code === "FORBIDDEN") return apiError(403, "FORBIDDEN", error.message);
      if (error.code === "INVALID")
        return NextResponse.json(
          { error: { code: "INVALID", message: error.message, fields: error.errors } },
          { status: 422, headers: { "Cache-Control": "no-store" } },
        );
    }
    console.error("[ai-visibility] check not saved:", errorLabel(error));
    return apiError(500, "FAILED", "The check was not saved.");
  }
}
