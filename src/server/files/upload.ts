/**
 * Reading an uploaded file from a request (B-21b) without trusting its size:
 * the body is read up to a cap and refused past it, so a huge or endless
 * upload never fills the server's memory before it is checked.
 */
import { MAX_UPLOAD_BYTES } from "./images";

/** Room for the form's boundaries and other fields around the file. */
const FORM_OVERHEAD_BYTES = 64 * 1024;

export class UploadError extends Error {
  constructor(
    readonly code: "TOO_LARGE" | "BAD_FORM",
    message: string,
  ) {
    super(message);
    this.name = "UploadError";
  }
}

/** The request's multipart form, read up to `maxFileBytes` (+ the form's overhead). Throws UploadError. */
export async function readCappedForm(
  request: Request,
  maxFileBytes: number = MAX_UPLOAD_BYTES,
): Promise<FormData> {
  const cap = maxFileBytes + FORM_OVERHEAD_BYTES;
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("multipart/form-data"))
    throw new UploadError("BAD_FORM", "Send the file as multipart/form-data");
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap)
    throw new UploadError("TOO_LARGE", "The upload is too large");
  if (!request.body) throw new UploadError("BAD_FORM", "The upload is empty");

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel();
      throw new UploadError("TOO_LARGE", "The upload is too large");
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return await new Response(body, { headers: { "content-type": type } }).formData();
  } catch {
    throw new UploadError("BAD_FORM", "The form could not be read");
  }
}
