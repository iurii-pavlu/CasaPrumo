import { NextResponse, type NextRequest } from "next/server";
import { AccessDenied, apiError, authorize, isCrossSite, requestAccess } from "@/server/access";
import { fileStorage } from "@/server/files";
import { thumbnailOf } from "@/server/files/images";
import { openJobPhoto } from "@/server/installer/photos";
import { appDb, dataSource } from "@/server/repositories";

/**
 * GET /api/jobs/<job id>/photos/<file id>[?size=thumb] (B-21b, BACKEND §10):
 * one photo of a job, from the private bucket through the app (the bucket is
 * never public). An installer opens the photos of their own jobs (the phone
 * app's gate), the office those of any job it may see in Jobs (the role
 * matrix); the database's row rules decide again which jobs those are.
 * Another job, a wrong file or no right all answer 404 alike. Browsers keep a
 * copy for 15 minutes at most and only for this person (BACKEND §10, "15 min
 * for app views"). `size=thumb`: a copy at most 320 px for lists.
 */
export async function GET(request: NextRequest, { params }: RouteContext<"/api/jobs/[id]/photos/[fileId]">) {
  if (isCrossSite(request)) return apiError(403, "CROSS_SITE", "Photos open from the app itself.");
  if (dataSource() !== "db") return apiError(404, "DEMO", "The demo has no stored photos.");
  // The installer through the phone app's gate, everyone else through Jobs in the role matrix.
  const access = await requestAccess();
  if (access.mode !== "real") return apiError(404, "DEMO", "The demo has no stored photos.");
  let viewer;
  try {
    viewer =
      access.viewer?.role === "installer"
        ? await authorize({ installerApp: true })
        : await authorize("jobs", "view");
  } catch (error) {
    if (!(error instanceof AccessDenied)) throw error;
    return error.status === 401
      ? apiError(401, "SIGNED_OUT", "Sign in first.")
      : apiError(403, "FORBIDDEN", "This role may not see job photos.");
  }
  if (!viewer) return apiError(401, "SIGNED_OUT", "Sign in first.");

  const storage = fileStorage();
  if (!storage) return apiError(503, "FILE_STORAGE_OFF", "File storage is not set up (S3_* in .env).");

  const { id, fileId } = await params;
  const photo = await openJobPhoto(await appDb(), storage, viewer, id, fileId);
  if (!photo) return apiError(404, "NOT_FOUND", "No such photo.");
  const bytes =
    request.nextUrl.searchParams.get("size") === "thumb" ? await thumbnailOf(photo.bytes) : photo.bytes;
  return new NextResponse(Buffer.from(bytes), {
    headers: {
      "Content-Type": photo.mime,
      "Content-Disposition": "inline",
      "Cache-Control": "private, max-age=900",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
