/**
 * A check from the browser to `POST /api/ai-visibility/checks` (C-21). Only a status and the wrong
 * fields come back, so the screen shows its own words, never the server's.
 */
import type { AiCheckErrors, AiCheckForm } from "@/lib/ai-visibility";

/** The server's limit (MAX_UPLOAD_BYTES): bigger files are not sent at all. */
const MAX_BYTES = 15 * 1024 * 1024;

export type CheckUploadStatus =
  "ok" | "demo" | "invalid" | "tooLarge" | "unsupported" | "storageOff" | "forbidden" | "error";

const byHttpStatus: Record<number, CheckUploadStatus> = {
  401: "forbidden",
  403: "forbidden",
  404: "demo",
  413: "tooLarge",
  415: "unsupported",
  422: "invalid",
  503: "storageOff",
};

/** Where a check's screenshot opens (the owner and a manager). */
export const screenshotPath = (checkId: string) =>
  `/api/ai-visibility/checks/${encodeURIComponent(checkId)}/screenshot`;

export async function uploadCheck(
  form: AiCheckForm,
  file: File | null,
): Promise<{ status: CheckUploadStatus; errors?: AiCheckErrors }> {
  if (file && file.size > MAX_BYTES) return { status: "tooLarge" };
  const body = new FormData();
  for (const [name, value] of Object.entries(form)) body.set(name, value);
  if (file) body.set("file", file);
  let response: Response;
  try {
    response = await fetch("/api/ai-visibility/checks", { method: "POST", body });
  } catch {
    return { status: "error" };
  }
  if (response.ok) return { status: "ok" };
  const answer = (await response.json().catch(() => null)) as { error?: { fields?: AiCheckErrors } } | null;
  return { status: byHttpStatus[response.status] ?? "error", errors: answer?.error?.fields };
}
