import { NextResponse, type NextRequest } from "next/server";
import { clientDataFile, clientDataFileName } from "@/server/exports/client-data";
import { AccessDenied, authorize } from "@/server/access";
import { exportDay, ExportNotFound, runExport } from "@/server/exports";

/**
 * GET /api/exports/client-data?client=<id>: the LGPD file of one client
 * (S-05), journalled as an `export` event naming who asked. Needs export
 * rights on Orders (the owner, `canManageClientData`; B-10): signed out 401,
 * any other role 403, checked before the client id is even read.
 */
export async function GET(request: NextRequest) {
  let viewer;
  try {
    viewer = await authorize("orders", "export");
  } catch (error) {
    if (error instanceof AccessDenied) {
      return NextResponse.json(
        { error: error.status === 401 ? "signed_out" : "forbidden" },
        { status: error.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    throw error;
  }
  const clientId = request.nextUrl.searchParams.get("client")?.trim() ?? "";
  if (!/^[\w-]{1,64}$/.test(clientId)) {
    return NextResponse.json({ error: "bad_client" }, { status: 400 });
  }
  const day = exportDay();
  const fileName = clientDataFileName(clientId, day);
  try {
    const file = await runExport(
      { section: "orders", entityType: "client_data", fileName, format: "json", filters: { clientId } },
      {
        headers: request.headers,
        actor: { actorType: "user", actorId: viewer?.personId ?? null, actorRole: viewer?.role ?? null },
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
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    throw error;
  }
}
