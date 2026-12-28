import { NextResponse, type NextRequest } from "next/server";
import { AccessDenied, apiError, authorize, isCrossSite, requestAccess } from "@/server/access";
import { fileStorage } from "@/server/files";
import { thumbnailOf } from "@/server/files/images";
import { openMeasurementPhoto } from "@/server/measurements/service";
import { appDb, dataSource } from "@/server/repositories";

/**
 * GET /api/orders/<order id>/measurements/<file id>[?size=thumb] (C-08, BACKEND §4.4, §10): the
 * photo of a measured value, from the private bucket through the app. An installer opens those of
 * the orders they are on (the phone app's gate), the owner and a manager those of any order; the
 * database's row rules decide again, so the accountant and a contractor get 404 like a wrong file.
 * It shows the inside of a client's home and an installer taken off the order must not see it any
 * more, so the browser keeps no copy at all.
 */
export async function GET(
  request: NextRequest,
  { params }: RouteContext<"/api/orders/[id]/measurements/[fileId]">,
) {
  if (isCrossSite(request)) return apiError(403, "CROSS_SITE", "Photos open from the app itself.");
  if (dataSource() !== "db") return apiError(404, "DEMO", "The demo has no stored photos.");
  const access = await requestAccess();
  if (access.mode !== "real") return apiError(404, "DEMO", "The demo has no stored photos.");
  let viewer;
  try {
    viewer =
      access.viewer?.role === "installer"
        ? await authorize({ installerApp: true })
        : await authorize("orders", "view");
  } catch (error) {
    if (!(error instanceof AccessDenied)) throw error;
    return error.status === 401
      ? apiError(401, "SIGNED_OUT", "Sign in first.")
      : apiError(403, "FORBIDDEN", "This role may not see measurements.");
  }
  if (!viewer) return apiError(401, "SIGNED_OUT", "Sign in first.");

  const storage = fileStorage();
  if (!storage) return apiError(503, "FILE_STORAGE_OFF", "File storage is not set up (S3_* in .env).");

  const { id, fileId } = await params;
  const photo = await openMeasurementPhoto(await appDb(), storage, viewer, id, fileId);
  if (!photo) return apiError(404, "NOT_FOUND", "No such photo.");
  const bytes =
    request.nextUrl.searchParams.get("size") === "thumb" ? await thumbnailOf(photo.bytes) : photo.bytes;
  return new NextResponse(Buffer.from(bytes), {
    headers: {
      "Content-Type": photo.mime,
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
