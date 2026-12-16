import { describe, expect, it } from "vitest";
import { readCappedForm, UploadError } from "./upload";

// B-21b review: the upload is read with a hard cap, whatever the request says about its size.

const BOUNDARY = "----casaprumo-test";

/** A multipart body with one `kind` field and one file of `fileBytes` bytes. */
function multipart(fileBytes: number): Uint8Array {
  const head = new TextEncoder().encode(
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="kind"\r\n\r\nafter\r\n` +
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="a.jpg"\r\n` +
      `Content-Type: image/jpeg\r\n\r\n`,
  );
  const tail = new TextEncoder().encode(`\r\n--${BOUNDARY}--\r\n`);
  const body = new Uint8Array(head.byteLength + fileBytes + tail.byteLength);
  body.set(head, 0);
  body.fill(0x61, head.byteLength, head.byteLength + fileBytes);
  body.set(tail, head.byteLength + fileBytes);
  return body;
}

/** A request whose body arrives in chunks, as from a phone, with the headers given. */
function upload(body: Uint8Array, headers: Record<string, string> = {}): Request {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < body.byteLength; at += 16 * 1024)
        controller.enqueue(body.slice(at, at + 16 * 1024));
      controller.close();
    },
  });
  return new Request("http://app.test/api/jobs/x/photos", {
    method: "POST",
    body: stream,
    headers: { "content-type": `multipart/form-data; boundary=${BOUNDARY}`, ...headers },
    // @ts-expect-error -- Node needs `duplex` for a streamed body; the DOM types do not list it yet.
    duplex: "half",
  });
}

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof UploadError) return error.code;
    throw error;
  }
}

describe("readCappedForm (B-21b, BACKEND §10)", () => {
  it("reads a form within the cap", async () => {
    const form = await readCappedForm(upload(multipart(1000)), 2000);
    expect(form.get("kind")).toBe("after");
    const file = form.get("file");
    expect(file).toBeInstanceOf(File);
    expect((file as File).size).toBe(1000);
  });

  it("refuses a body past the cap even when no size is declared", async () => {
    // Cap = 1000 + 64 KB of form room, so the file has to be well past it.
    expect(await codeOf(readCappedForm(upload(multipart(200 * 1024)), 1000))).toBe("TOO_LARGE");
  });

  it("refuses at once when the declared size is over the cap", async () => {
    const request = upload(multipart(10), { "content-length": String(50 * 1024 * 1024) });
    expect(await codeOf(readCappedForm(request, 1000))).toBe("TOO_LARGE");
  });

  it("refuses a body that is not multipart/form-data, or a broken form", async () => {
    expect(
      await codeOf(readCappedForm(upload(multipart(10), { "content-type": "application/json" }), 1000)),
    ).toBe("BAD_FORM");
    const broken = upload(new TextEncoder().encode("no boundary here"));
    expect(await codeOf(readCappedForm(broken, 1000))).toBe("BAD_FORM");
  });
});
