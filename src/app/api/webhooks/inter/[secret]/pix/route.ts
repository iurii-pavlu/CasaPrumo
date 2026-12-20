import { after, NextResponse, type NextRequest } from "next/server";
import { appPixProvider } from "@/server/payments/app-provider";
import { PixError } from "@/server/payments/errors";
import { notifyPixReceived } from "@/server/payments/pix-alert";
import { CLIENT_CERT_HEADER, receivePixWebhook } from "@/server/payments/webhook-intake";
import { appDb, dataSource } from "@/server/repositories";
import { resolveTelegramClient } from "@/server/telegram";

/** A delivery larger than this is refused unread (the BCB body is a few KB per Pix). */
const MAX_BODY_BYTES = 1_000_000;

const answer = (status: number, code: string) =>
  NextResponse.json({ code }, { status, headers: { "Cache-Control": "no-store" } });

/**
 * POST /api/webhooks/inter/<secret>/pix (B-24b, docs/BACKEND.md §4.4): Banco
 * Inter's notice of received Pix. Public on purpose (the bank has no session):
 * the delivery is trusted only through the shared secret in the path
 * (`INTER_WEBHOOK_SECRET`, the URL registered at the bank, which appends
 * `/pix`), the client certificate the proxy verified (real bank), and the
 * bank's own record of each Pix, asked for before anything is booked. Answers
 * 200 when handled (repeats included), 401/400 for a refused delivery, 503
 * when the bank should retry.
 */
export async function POST(
  request: NextRequest,
  { params }: RouteContext<"/api/webhooks/inter/[secret]/pix">,
) {
  if (dataSource() !== "db") return answer(404, "DEMO");
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return answer(413, "TOO_LARGE");
  const body = await request.text();
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) return answer(413, "TOO_LARGE");
  const { secret } = await params;

  let provider;
  try {
    provider = appPixProvider();
  } catch (error) {
    if (!(error instanceof PixError)) throw error;
    console.error("[pix] webhook: provider not configured:", error.code);
    return answer(503, "PIX_NOT_CONFIGURED");
  }
  const db = await appDb();
  const result = await receivePixWebhook(db, provider, {
    body,
    providedSecret: secret,
    clientCertVerified: request.headers.get(CLIENT_CERT_HEADER) === "SUCCESS",
  });
  if (result.booked.length > 0)
    after(async () => {
      try {
        const { client } = await resolveTelegramClient(db);
        await notifyPixReceived(db, client, result.booked);
      } catch (error) {
        console.error("[pix] owner message failed:", (error as Error).name);
      }
    });
  return answer(result.status, result.code);
}
