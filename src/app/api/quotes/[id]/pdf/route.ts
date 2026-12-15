import { NextResponse, type NextRequest } from "next/server";
import { apiError, authorizeRoute, routeActor } from "@/server/access";
import { auditContextFromRequest } from "@/server/audit/context";
import { QuoteError } from "@/server/quotes";
import { issueQuotePdf } from "@/server/quotes/pdf";
import { quotePdfRuntime } from "@/server/quotes/pdf/runtime";

/**
 * GET /api/quotes/<order number>/pdf (B-16): the client PDF of the order's
 * newest quote, made from the stored quote (never priced on the client) and
 * kept in the S3 storage, journalled as an `export`. The client's signed link
 * (valid until the PDF's validity date) comes back in `X-Quote-Client-Link`.
 * Needs edit rights on Orders (B-10 matrix, as pricing a quote); a request
 * started by another site is refused (BACKEND §14: it writes to the journal).
 * Errors follow BACKEND §6. Route handlers run on Node, which react-pdf and
 * the S3 client need.
 */
export async function GET(request: NextRequest, { params }: RouteContext<"/api/quotes/[id]/pdf">) {
  const access = await authorizeRoute(request, "orders", "edit");
  if (!access.ok) return access.response;
  if (!access.viewer)
    return apiError(404, "DEMO", "The demo has no server PDF; the preview page shows the layout.");
  const viewer = access.viewer;

  const { id } = await params;
  if (!/^\d{1,9}$/.test(id)) return apiError(400, "BAD_ORDER", "The order number is not valid.");
  const deps = await quotePdfRuntime();
  if (!deps) return apiError(503, "FILE_STORAGE_OFF", "File storage is not set up (S3_* in .env).");

  try {
    const pdf = await issueQuotePdf(
      deps,
      auditContextFromRequest(request.headers, routeActor(viewer)),
      viewer.personId,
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
