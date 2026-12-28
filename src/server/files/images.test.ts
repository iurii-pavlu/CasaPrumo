import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { ImageError, jpegOf, MAX_UPLOAD_BYTES, prepareImage, thumbnailOf } from "./images";

/** A camera-like JPEG: `width` × `height` pixels, EXIF with GPS and the given orientation. */
async function cameraJpeg(width: number, height: number, orientation = 1): Promise<Uint8Array> {
  const data = await sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 120, b: 40 } },
  })
    .jpeg({ quality: 80 })
    .withExif({
      IFD0: { Make: "PhoneCo", Model: "Test 1" },
      // GPS of an invented spot; must never survive the upload.
      IFD3: {
        GPSLatitudeRef: "S",
        GPSLatitude: "26/1 55/1 0/1",
        GPSLongitudeRef: "W",
        GPSLongitude: "49/1 4/1 0/1",
      },
    })
    .withMetadata({ orientation })
    .toBuffer();
  return new Uint8Array(data);
}

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof ImageError) return error.code;
    throw error;
  }
}

describe("prepareImage (B-21b, BACKEND §10)", () => {
  it("shrinks to fit 2000 px, writes WebP and drops EXIF and GPS", async () => {
    const input = await cameraJpeg(4000, 3000);
    expect((await sharp(input).metadata()).exif).toBeDefined();

    const out = await prepareImage(input);
    expect(out.mime).toBe("image/webp");
    expect([out.width, out.height]).toEqual([2000, 1500]);
    const meta = await sharp(out.bytes).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(Buffer.from(out.bytes).includes("PhoneCo")).toBe(false);
  });

  it("turns a sideways photo upright by its EXIF orientation", async () => {
    // Orientation 6: stored landscape, shown portrait.
    const out = await prepareImage(await cameraJpeg(1200, 800, 6));
    expect([out.width, out.height]).toEqual([800, 1200]);
  });

  it("never enlarges a small picture", async () => {
    const png = new Uint8Array(
      await sharp({ create: { width: 640, height: 480, channels: 4, background: "#fff" } })
        .png()
        .toBuffer(),
    );
    const out = await prepareImage(png);
    expect([out.width, out.height]).toEqual([640, 480]);
  });

  it("refuses an empty file, a file over 15 MB, text and an unsupported picture", async () => {
    expect(await codeOf(prepareImage(new Uint8Array()))).toBe("EMPTY");
    expect(await codeOf(prepareImage(new Uint8Array(MAX_UPLOAD_BYTES + 1)))).toBe("TOO_LARGE");
    expect(await codeOf(prepareImage(new TextEncoder().encode("hello, not a photo")))).toBe("NOT_AN_IMAGE");
    const gif = new Uint8Array(
      await sharp({ create: { width: 10, height: 10, channels: 3, background: "#000" } })
        .gif()
        .toBuffer(),
    );
    expect(await codeOf(prepareImage(gif))).toBe("UNSUPPORTED_IMAGE");
  });

  it("refuses a picture with too many pixels (a small file that unpacks huge)", async () => {
    const huge = new Uint8Array(
      await sharp({ create: { width: 10_000, height: 8_000, channels: 3, background: "#000" } })
        .png({ compressionLevel: 9 })
        .toBuffer(),
    );
    expect(huge.byteLength).toBeLessThan(MAX_UPLOAD_BYTES);
    expect(await codeOf(prepareImage(huge))).toBe("TOO_LARGE");
  });

  it("turns a stored photo into a JPEG of the same size without metadata (C-03)", async () => {
    const out = await prepareImage(await cameraJpeg(1200, 800));
    const jpeg = await sharp(await jpegOf(out.bytes)).metadata();
    expect([jpeg.format, jpeg.width, jpeg.height]).toEqual(["jpeg", 1200, 800]);
    expect(jpeg.exif ?? jpeg.xmp ?? jpeg.iptc).toBeUndefined();
  });

  it("makes a thumbnail within the asked side", async () => {
    const out = await prepareImage(await cameraJpeg(3000, 2000));
    const thumb = await sharp(await thumbnailOf(out.bytes)).metadata();
    expect([thumb.width, thumb.height]).toEqual([320, 213]);
  });
});
