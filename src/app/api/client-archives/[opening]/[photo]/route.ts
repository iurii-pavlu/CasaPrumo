import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { AccessDenied, apiError, authorize, isCrossSite } from "@/server/access";
import { ArchiveError, readArchivedPhoto } from "@/server/clients/archive";
import { archiveStore } from "@/server/clients/archive-store";
import { fileStorage } from "@/server/files";
import { appDb, dataSource } from "@/server/repositories";

const input = z.object({ opening: z.uuid(), photo: z.coerce.number().int().min(0).max(10_000) });

/**
 * GET /api/client-archives/<opening id>/<n> (C-30c, LGPD): the n-th photo of a closed archive, only for
 * the owner who opened it with a reason, for half an hour (`openArchive`, src/server/clients/archive.ts).
 * No opening, another person's or an old one answers 404. Browsers keep no copy.
 */
export async function GET(
  request: NextRequest,
  { params }: RouteContext<"/api/client-archives/[opening]/[photo]">,
) {
  if (isCrossSite(request)) return apiError(403, "CROSS_SITE", "Photos open from the app itself.");
  if (dataSource() !== "db") return apiError(404, "DEMO", "The demo has no archives.");
  let viewer;
  try {
    viewer = await authorize("settings", "view");
  } catch (error) {
    if (!(error instanceof AccessDenied)) throw error;
    return error.status === 401
      ? apiError(401, "SIGNED_OUT", "Sign in first.")
      : apiError(403, "FORBIDDEN", "Only the owner opens an archive.");
  }
  if (!viewer) return apiError(401, "SIGNED_OUT", "Sign in first.");
  const asked = input.safeParse(await params);
  if (!asked.success) return apiError(404, "NOT_FOUND", "No such photo.");
  const store = archiveStore(fileStorage());
  if (!store) return apiError(503, "FILE_STORAGE_OFF", "File storage is not set up (S3_* in .env).");

  let found;
  try {
    const { opening, photo } = asked.data;
    found = await readArchivedPhoto(await appDb(), store, viewer.personId, opening, photo);
  } catch (error) {
    if (!(error instanceof ArchiveError)) throw error;
  }
  if (!found) return apiError(404, "NOT_FOUND", "No such photo.");
  return new NextResponse(new Uint8Array(found.bytes), {
    headers: {
      "Content-Type": found.photo.mime,
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
