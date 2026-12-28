/**
 * What every photo upload of the phone app passes after its gate and before its own service (B-21b,
 * C-08, docs/BACKEND.md §10): the file storage set up, the body read with a hard cap, and the
 * picture made safe (`prepareImage`: WebP, ≤ 2000 px, no EXIF or GPS). The route has already
 * checked who is asking (`authorize`); the service then checks the job.
 */
import type { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/server/access";
import { fileStorage, type FileStorage } from "@/server/files";
import { ImageError, prepareImage, type PreparedImage } from "@/server/files/images";
import { readCappedForm, UploadError } from "@/server/files/upload";

export type PhotoUpload<T> =
  { refused: NextResponse } | { refused?: undefined; storage: FileStorage; target: T; image: PreparedImage };

/** `target` reads the form's other fields; null when they are wrong, which answers `expected`. */
export async function receivePhoto<T>(
  request: NextRequest,
  target: (form: FormData) => T | null,
  expected: string,
): Promise<PhotoUpload<T>> {
  const refuse = (status: number, code: string, message: string) => ({
    refused: apiError(status, code, message),
  });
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
    return { storage, target: wanted, image };
  } catch (error) {
    if (!(error instanceof ImageError)) throw error;
    return refuse(error.code === "TOO_LARGE" ? 413 : 415, error.code, error.message);
  }
}
