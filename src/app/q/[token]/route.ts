import { NextResponse, type NextRequest } from "next/server";
import { openClientQuotePdf } from "@/server/quotes/pdf";
import { quotePdfRuntime } from "@/server/quotes/pdf/runtime";

export const runtime = "nodejs";

/** Client-facing, so PT-BR (CLAUDE.md). The same answer for every refusal: a stranger learns nothing. */
const GONE = "Este link de orçamento não é válido ou expirou. Peça um novo à Casa Prumo.";

const privateHeaders = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

/**
 * GET /q/<token> (B-16, docs/BACKEND.md §10): the quote PDF a client opens
 * from the link they were sent. Public on purpose (no sign-in for clients):
 * the token is signed and expires with the quote's validity date, and it
 * opens only the quote's current PDF. The private bucket is read here, on the
 * server; it is never reachable from the internet.
 */
export async function GET(_request: NextRequest, { params }: RouteContext<"/q/[token]">) {
  const { token } = await params;
  const deps = await quotePdfRuntime();
  const pdf = deps && token.length <= 128 ? await openClientQuotePdf(deps, token) : null;
  if (!pdf)
    return new NextResponse(GONE, {
      status: 404,
      headers: { ...privateHeaders, "Content-Type": "text/plain; charset=utf-8" },
    });
  return new NextResponse(Buffer.from(pdf.bytes), {
    headers: {
      ...privateHeaders,
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${pdf.fileName}"`,
    },
  });
}
