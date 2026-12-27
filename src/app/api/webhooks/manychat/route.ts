import { NextResponse, type NextRequest } from "next/server";
import { MAX_BOT_BODY_BYTES } from "@/server/bot/payload";
import { bearerSecret, receiveBotWebhook } from "@/server/bot/webhook";
import { appDb, dataSource } from "@/server/repositories";

const answer = (status: number, code: string) =>
  NextResponse.json({ code }, { status, headers: { "Cache-Control": "no-store" } });

/**
 * POST /api/webhooks/manychat (C-09, docs/BACKEND.md §21): each step of the
 * Instagram Direct bot, sent by ManyChat's External Request. Public on purpose
 * (ManyChat has no session): the shared secret in `Authorization: Bearer …`
 * (`MANYCHAT_WEBHOOK_SECRET`) decides, checked before the body is parsed.
 * Answers 200 when handled (repeats included), 401 or 400 for a refused call.
 */
export async function POST(request: NextRequest) {
  if (dataSource() !== "db") return answer(404, "DEMO");
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BOT_BODY_BYTES)
    return answer(413, "TOO_LARGE");
  const body = await request.text();
  if (Buffer.byteLength(body) > MAX_BOT_BODY_BYTES) return answer(413, "TOO_LARGE");
  const result = await receiveBotWebhook(await appDb(), {
    body,
    providedSecret: bearerSecret(request.headers.get("authorization")),
  });
  return answer(result.status, result.code);
}
