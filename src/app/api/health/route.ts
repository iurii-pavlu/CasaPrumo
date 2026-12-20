import { connection, NextResponse } from "next/server";
import { checkHealth } from "@/server/health";
import { appDb, dataSource } from "@/server/repositories";

/**
 * GET /api/health (B-38a): 200 `{"status":"ok"}` when the panel can serve,
 * 503 `{"status":"unavailable"}` when the database does not answer as the
 * app's login. Public on purpose (listed in the gate test of B-10): the
 * container check, the reverse proxy and the outside uptime monitor have no
 * session, and the answer carries nothing but that one word.
 */
export async function GET() {
  await connection();
  const health = await checkHealth(dataSource(), appDb);
  return NextResponse.json(
    { status: health.ok ? "ok" : "unavailable" },
    { status: health.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
