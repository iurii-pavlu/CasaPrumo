import { NextResponse, type NextRequest } from "next/server";
import { clientDataFile, clientDataFileName } from "@/server/exports/client-data";
import { apiError, authorizeRoute, routeActor } from "@/server/access";
import { exportDay, ExportNotFound, runExport } from "@/server/exports";

/**
 * GET /api/exports/client-data?client=<id>: the LGPD file of one client
 * (S-05), journalled as an `export` event naming who asked. Needs export
 * rights on Orders (the owner, `canManageClientData`; B-10): signed out 401,
 * any other role 403, checked before the client id is even read. A request
 * started by another site is refused (BACKEND §14): the download writes to the
 * journal, so a link on a foreign page must not make one. Errors follow BACKEND §6.
 */
export async function GET(request: NextRequest) {
  const access = await authorizeRoute(request, "orders", "export");
  if (!access.ok) return access.response;
  const clientId = request.nextUrl.searchParams.get("client")?.trim() ?? "";
  if (!/^[\w-]{1,64}$/.test(clientId)) {
    return apiError(400, "BAD_CLIENT", "The client id is not valid.");
  }
  const day = exportDay();
  const fileName = clientDataFileName(clientId, day);
  try {
    const file = await runExport(
      { section: "orders", entityType: "client_data", fileName, format: "json", filters: { clientId } },
      {
        headers: request.headers,
        actor: routeActor(access.viewer),
      },
      async (repositories) => {
        const found = clientDataFile(await repositories.orders.load(), clientId, day, repositories.source);
        if (!found) throw new ExportNotFound(`client ${clientId}`);
        return found;
      },
    );
    return new NextResponse(file.content, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ExportNotFound) {
      return apiError(404, "CLIENT_NOT_FOUND", "No such client.");
    }
    throw error;
  }
}
