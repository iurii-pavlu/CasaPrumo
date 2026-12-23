import { connection, NextResponse } from "next/server";
import { checkHealth, checkJobsHealth } from "@/server/health";
import { appDb, dataSource } from "@/server/repositories";

/**
 * GET /api/health (B-38a): 200 `{"status":"ok"}` when the panel can serve,
 * 503 `{"status":"unavailable"}` when the database does not answer as the
 * app's login. Public on purpose (listed in the gate test of B-10): the
 * container check, the reverse proxy and the outside uptime monitor have no
 * session, and the answer carries nothing but that one word.
 *
 * `?jobs=1` (S6) asks instead whether the background worker is alive (a job
 * started in the last 5 minutes), for a second outside monitor: the worker
 * cannot report that it is down. Same two words, nothing else.
 */
export async function GET(request: Request) {
  await connection();
  const jobs = new URL(request.url).searchParams.get("jobs") === "1";
  const health = jobs ? await checkJobsHealth(dataSource(), appDb) : await checkHealth(dataSource(), appDb);
  return NextResponse.json(
    { status: health.ok ? "ok" : "unavailable" },
    { status: health.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
