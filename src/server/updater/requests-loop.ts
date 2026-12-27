/**
 * The worker's loop for the owner's update commands (B-43b): every few seconds
 * it sends what is waiting in `updater_requests` to the updater agent, so
 * «Проверить обновления» answers in seconds, not at the next minute's job.
 * Runs next to the jobs until the worker stops (scripts/worker.mts).
 */
import type { DbExecutor } from "@/server/audit/types";
import { agentClient, readAgentEnv } from "./agent";
import { processUpdaterRequests } from "./service";

export const REQUEST_POLL_MS = 3_000;

export async function runUpdaterRequests(
  db: DbExecutor,
  { signal, intervalMs = REQUEST_POLL_MS }: { signal: AbortSignal; intervalMs?: number },
): Promise<void> {
  const ask = agentClient(readAgentEnv());
  while (!signal.aborted) {
    try {
      await processUpdaterRequests(db, ask);
    } catch (error) {
      console.error(
        JSON.stringify({ level: "error", msg: "updater requests failed", reason: (error as Error)?.name }),
      );
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, intervalMs);
      signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
    });
  }
}
