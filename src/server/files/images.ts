/**
 * Uploaded pictures, made safe to keep (docs/BACKEND.md §10, B-21b): at most
 * 15 MB in, only JPEG, PNG, WebP or HEIF/AVIF that decodes, turned upright by
 * its EXIF orientation, shrunk to fit 2000 × 2000 px (never enlarged) and
 * saved as WebP with **no metadata at all**: EXIF, GPS, XMP and the camera's
 * ICC profile are dropped (sharp writes none unless asked). The result is
 * read back to prove it carries no EXIF before anything is stored.
 */
import sharp, { type Metadata } from "sharp";

/** Largest upload taken (BACKEND §10). */
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
/** Longest side of a stored picture (BACKEND §10). */
export const MAX_IMAGE_SIDE = 2000;
/**
 * Most pixels a picture may have before it is refused: a 64 MP phone photo
 * passes, a small file that unpacks into a huge bitmap (a "pixel bomb") does not.
 */
export const MAX_INPUT_PIXELS = 70_000_000;
/** WebP quality: photos of a finished job stay sharp at about a third of a JPEG's size. */
const WEBP_QUALITY = 82;

const ACCEPTED_FORMATS: ReadonlySet<string> = new Set(["jpeg", "png", "webp", "heif"]);

export type ImageErrorCode = "EMPTY" | "TOO_LARGE" | "NOT_AN_IMAGE" | "UNSUPPORTED_IMAGE";

export class ImageError extends Error {
  constructor(
    readonly code: ImageErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ImageError";
  }
}

export interface PreparedImage {
  bytes: Uint8Array;
  mime: "image/webp";
  width: number;
  height: number;
}

/** The picture as it is stored: upright, ≤ 2000 px, WebP, no metadata. Throws ImageError. */
export async function prepareImage(input: Uint8Array): Promise<PreparedImage> {
  if (input.byteLength === 0) throw new ImageError("EMPTY", "The file is empty");
  if (input.byteLength > MAX_UPLOAD_BYTES)
    throw new ImageError("TOO_LARGE", `The file is over ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`);

  const options = { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" as const };
  let header: Metadata;
  try {
    // The header only: no pixels are decoded here, so the size is checked before any are.
    header = await sharp(input, { limitInputPixels: false }).metadata();
  } catch {
    throw new ImageError("NOT_AN_IMAGE", "The file is not a picture");
  }
  const { format, width = 0, height = 0 } = header;
  if (!format || !ACCEPTED_FORMATS.has(format))
    throw new ImageError("UNSUPPORTED_IMAGE", `Pictures of type ${format ?? "unknown"} are not taken`);
  if (width * height > MAX_INPUT_PIXELS) throw new ImageError("TOO_LARGE", "The picture has too many pixels");

  let output: { data: Buffer; info: { width: number; height: number } };
  try {
    output = await sharp(input, options)
      // Upright by the EXIF orientation before the EXIF is dropped.
      .rotate()
      .resize({
        width: MAX_IMAGE_SIDE,
        height: MAX_IMAGE_SIDE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer({ resolveWithObject: true });
  } catch (error) {
    const pixels = error instanceof Error && /pixel limit/i.test(error.message);
    throw new ImageError(
      pixels ? "TOO_LARGE" : "UNSUPPORTED_IMAGE",
      pixels ? "The picture has too many pixels" : "The picture could not be read",
    );
  }

  // Belt and braces: what is stored carries no EXIF (and so no GPS) whatever the input held.
  const stored = await sharp(output.data).metadata();
  if (stored.exif || stored.xmp || stored.iptc)
    throw new Error("prepareImage: metadata survived the conversion");
  return {
    bytes: new Uint8Array(output.data.buffer, output.data.byteOffset, output.data.byteLength),
    mime: "image/webp",
    width: output.info.width,
    height: output.info.height,
  };
}

/**
 * A stored photo as the JPEG a person takes out of the panel (C-03): Instagram
 * and Google Business take JPEG everywhere, WebP not. No metadata, as stored.
 */
export async function jpegOf(stored: Uint8Array): Promise<Uint8Array> {
  const data = await sharp(stored, { limitInputPixels: MAX_INPUT_PIXELS })
    // JPEG has no transparency: a PNG's clear parts turn white, not black.
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 92 })
    .toBuffer();
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

/** A small copy for a list of pictures (the phone's strip, the job card): ≤ `side` px, WebP. */
export async function thumbnailOf(stored: Uint8Array, side = 320): Promise<Uint8Array> {
  const data = await sharp(stored, { limitInputPixels: MAX_INPUT_PIXELS })
    .resize({ width: side, height: side, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 70 })
    .toBuffer();
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}
