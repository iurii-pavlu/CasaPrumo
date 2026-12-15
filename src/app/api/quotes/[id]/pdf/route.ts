import { NextResponse, type NextRequest } from "next/server";
import { auditContextFromRequest } from "@/server/audit/context";
import { authDeps, getCurrentSession } from "@/server/auth";
import { QuoteError } from "@/server/quotes";
import { issueQuotePdf } from "@/server/quotes/pdf";
import { quotePdfRuntime } from "@/server/quotes/pdf/runtime";

/** The BACKEND §6 error body. (Route handlers run on Node by default: react-pdf and the S3 client need it.) */
function apiError(status: number, code: string, message: string) {
  return NextResponse.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * GET /api/quotes/<order number>/pdf (B-16): the client PDF of the order's
 * newest quote, made from the stored quote (never priced on the client) and
 * kept in the S3 storage, journalled as an `export`. The client's signed link
 * (valid until the quote's validity date) comes back in `X-Quote-Client-Link`.
 * Signed-in owner or manager only; a request started by another site is
 * refused (BACKEND §14: it writes to the journal). Errors follow BACKEND §6.
 */
export async function GET(request: NextRequest, { params }: RouteContext<"/api/quotes/[id]/pdf">) {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none")
    return apiError(403, "CROSS_SITE", "Downloads start from the panel itself.");
  const auth = await authDeps();
  if (!auth) return apiError(404, "DEMO", "The demo has no server PDF; the preview page shows the layout.");
  const session = await getCurrentSession(auth, request.headers);
  if (!session) return apiError(401, "SIGNED_OUT", "Sign in first.");

  const { id } = await params;
  if (!/^\d{1,9}$/.test(id)) return apiError(400, "BAD_ORDER", "The order number is not valid.");
  const deps = await quotePdfRuntime();
  if (!deps) return apiError(503, "FILE_STORAGE_OFF", "File storage is not set up (S3_* in .env).");

  try {
    const pdf = await issueQuotePdf(
      deps,
      auditContextFromRequest(request.headers, {
        actorType: "user",
        actorId: session.userId,
        actorRole: session.role,
      }),
      session.userId,
      Number(id),
    );
    return new NextResponse(Buffer.from(pdf.bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${pdf.fileName}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Quote-Client-Link": pdf.clientLink,
        "X-Quote-Valid-Until": pdf.validUntil.toISOString(),
      },
    });
  } catch (error) {
    if (error instanceof QuoteError)
      return NextResponse.json(error.toBody(), {
        status: error.status,
        headers: { "Cache-Control": "no-store" },
      });
    throw error;
  }
}
