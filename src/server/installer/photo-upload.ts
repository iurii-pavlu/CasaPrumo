/**
 * What every photo upload of the phone app passes before its own service runs (B-21b, C-08,
 * docs/BACKEND.md §10, §14): started by the app itself, an installer or the owner signed in, the
 * file storage set up, the body read with a hard cap, and the picture made safe (`prepareImage`:
 * WebP, ≤ 2000 px, no EXIF or GPS). The service then checks the job.
 */
import type { NextRequest, NextResponse } from "next/server";
import { AccessDenied, apiError, authorize, isCrossSite, type SignedInViewer } from "@/server/access";
import { fileStorage, type FileStorage } from "@/server/files";
import { ImageError, prepareImage, type PreparedImage } from "@/server/files/images";
import { readCappedForm, UploadError } from "@/server/files/upload";
import { dataSource } from "@/server/repositories";

export type PhotoUpload<T> =
  | { refused: NextResponse }
  | { refused?: undefined; viewer: SignedInViewer; storage: FileStorage; target: T; image: PreparedImage };

/** `target` reads the form's other fields; null when they are wrong, which answers `expected`. */
export async function receivePhoto<T>(
  request: NextRequest,
  target: (form: FormData) => T | null,
  expected: string,
): Promise<PhotoUpload<T>> {
  const refuse = (status: number, code: string, message: string) => ({
    refused: apiError(status, code, message),
  });
  if (isCrossSite(request)) return refuse(403, "CROSS_SITE", "Uploads start from the app itself.");
  if (dataSource() !== "db") return refuse(404, "DEMO", "The demo keeps photos on the phone only.");
  let viewer;
  try {
    viewer = await authorize({ installerApp: true });
  } catch (error) {
    if (!(error instanceof AccessDenied)) throw error;
    return error.status === 401
      ? refuse(401, "SIGNED_OUT", "Sign in first.")
      : refuse(403, "FORBIDDEN", "This role may not do this.");
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return refuse(401, "SIGNED_OUT", "Sign in first.");
  if (viewer.role !== "installer" && viewer.role !== "owner")
    return refuse(403, "FORBIDDEN", "Only installers add job photos.");

  const storage = fileStorage();
  if (!storage) return refuse(503, "FILE_STORAGE_OFF", "File storage is not set up (S3_* in .env).");

  let form: FormData;
  try {
    form = await readCappedForm(request);
  } catch (error) {
    if (!(error instanceof UploadError)) throw error;
    return error.code === "TOO_LARGE"
      ? refuse(413, "TOO_LARGE", "The photo is over 15 MB.")
      : refuse(400, "BAD_FORM", error.message);
  }
  const wanted = target(form);
  const file = form.get("file");
  if (wanted === null || !(file instanceof File)) return refuse(400, "INVALID_INPUT", expected);

  try {
    const image = await prepareImage(new Uint8Array(await file.arrayBuffer()));
    return { viewer, storage, target: wanted, image };
  } catch (error) {
    if (!(error instanceof ImageError)) throw error;
    return refuse(error.code === "TOO_LARGE" ? 413 : 415, error.code, error.message);
  }
}
