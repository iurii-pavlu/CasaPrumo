import { NextResponse, type NextRequest } from "next/server";
import { clientDataFile, clientDataFileName } from "@/server/exports/client-data";
import { exportDay, ExportNotFound, runExport } from "@/server/exports";

/**
 * GET /api/exports/client-data?client=<id>: the LGPD file of one client
 * (S-05), journalled as an `export` event. The caller is not known until the
 * real sign-in (B-08) and the server-side permission check (B-10) are wired
 * in front of the Orders screens; until then the entry names no person.
 */
export async function GET(request: NextRequest) {
  const clientId = request.nextUrl.searchParams.get("client")?.trim() ?? "";
  if (!/^[\w-]{1,64}$/.test(clientId)) {
    return NextResponse.json({ error: "bad_client" }, { status: 400 });
  }
  const day = exportDay();
  const fileName = clientDataFileName(clientId, day);
  try {
    const file = await runExport(
      { section: "orders", entityType: "client_data", fileName, format: "json", filters: { clientId } },
      { headers: request.headers, actor: { actorType: "user", actorId: null, actorRole: null } },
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
