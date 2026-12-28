import { NextResponse, type NextRequest } from "next/server";
import { apiError, authorizeRoute } from "@/server/access";
import { openScreenshot } from "@/server/ai-visibility/checks";
import { fileStorage } from "@/server/files";
import { appDb, dataSource } from "@/server/repositories";

/**
 * GET /api/ai-visibility/checks/<id>/screenshot (C-21): the screenshot of a check, for whoever may
 * open Metrics; the row rules decide again (the owner and a manager). No right, no check or no
 * screenshot all answer 404 alike.
 */
export async function GET(
  request: NextRequest,
  { params }: RouteContext<"/api/ai-visibility/checks/[id]/screenshot">,
) {
  if (dataSource() !== "db") return apiError(404, "DEMO", "The demo has no stored screenshots.");
  const access = await authorizeRoute(request, "metrics", "view");
  if (!access.ok) return access.response;
  if (!access.viewer) return apiError(401, "SIGNED_OUT", "Sign in first.");

  const storage = fileStorage();
  if (!storage) return apiError(503, "FILE_STORAGE_OFF", "File storage is not set up (S3_* in .env).");

  const { id } = await params;
  const picture = await openScreenshot(await appDb(), storage, access.viewer, id);
  if (!picture) return apiError(404, "NOT_FOUND", "No such screenshot.");
  return new NextResponse(Buffer.from(picture.bytes), {
    headers: {
      "Content-Type": picture.mime,
      "Content-Disposition": "inline",
      "Cache-Control": "private, max-age=900",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
