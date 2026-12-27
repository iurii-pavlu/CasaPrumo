import { NextResponse, type NextRequest } from "next/server";
import { canDownloadPortfolio } from "@/lib/permissions";
import { apiError, authorizeRoute, routeActor } from "@/server/access";
import { auditContextFromRequest } from "@/server/audit";
import { fileStorage } from "@/server/files";
import { PhotoConsentError } from "@/server/photo-consent/errors";
import { exportPortfolioPhoto } from "@/server/portfolio/export";
import { appDb, dataSource } from "@/server/repositories";

/**
 * GET /api/exports/portfolio-photo?file=<file id> (C-03, BACKEND §8.1, §10): one
 * after-photo of a finished work as a JPEG, only while the client's consent
 * stands, journalled as an `export`. Needs view rights on Marketing and is the
 * owner's alone. A request started by another site is refused (BACKEND §14: it
 * writes to the journal). No consent and no such photo answer alike.
 */
export async function GET(request: NextRequest) {
  const access = await authorizeRoute(request, "marketing", "view");
  if (!access.ok) return access.response;
  if (dataSource() !== "db" || !access.viewer)
    return apiError(404, "DEMO", "The demo has no stored photos.");
  const { viewer } = access;
  if (!canDownloadPortfolio(viewer.role))
    return apiError(403, "FORBIDDEN", "Only the owner downloads portfolio photos.");
  const storage = fileStorage();
  if (!storage) return apiError(503, "FILE_STORAGE_OFF", "File storage is not set up (S3_* in .env).");

  const fileId = request.nextUrl.searchParams.get("file")?.trim() ?? "";
  try {
    const photo = await exportPortfolioPhoto(
      await appDb(),
      storage,
      auditContextFromRequest(request.headers, routeActor(viewer)),
      viewer.personId,
      fileId,
    );
    return new NextResponse(Buffer.from(photo.bytes), {
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Disposition": `attachment; filename="${photo.fileName}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof PhotoConsentError)
      return error.code === "FORBIDDEN"
        ? apiError(403, "FORBIDDEN", "Only the owner downloads portfolio photos.")
        : apiError(404, "NOT_FOUND", "No such photo in the portfolio.");
    throw error;
  }
}
