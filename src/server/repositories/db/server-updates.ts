/**
 * Settings → «Сервер и обновления» from PostgreSQL (B-43b-2, docs/BACKEND.md §18):
 * the updater agent's state as the worker copied it, the update history and the
 * owner's newest command. Row-level security lets only the owner read these
 * tables; anyone else reads nothing (and an empty state).
 */
import { desc, eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import type {
  AgentLink,
  HistoryOutcome,
  LiveRequest,
  LiveRun,
  ServerUpdatesLive,
  UpdaterCommandName,
} from "@/features/settings/server-updates-data";
import type { DbExecutor } from "@/server/audit/types";
import { checkSchema, healthSchema, runSchema } from "@/server/updater/agent";

const HISTORY_ROWS = 20;
/** The worker syncs every minute: older than this, the panel no longer knows the agent's state. */
const STALE_MS = 3 * 60_000;

const iso = (value: Date | string | null | undefined) =>
  value === null || value === undefined ? null : new Date(value).toISOString();

function linkOf(syncedAt: Date | null, syncError: string | null, now: Date): AgentLink {
  if (syncError === "NOT_SET_UP") return "not_set_up";
  if (syncError === "BAD_ANSWER") return "bad_answer";
  if (syncError) return "unreachable";
  if (!syncedAt) return "never";
  return now.getTime() - syncedAt.getTime() > STALE_MS ? "unreachable" : "ok";
}

function runOf(raw: unknown): LiveRun | null {
  const parsed = runSchema.safeParse(raw);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    kind: r.kind,
    version: r.version,
    fromVersion: r.from ?? null,
    startedAt: r.startedAt,
    endedAt: r.endedAt ?? null,
    seconds: r.seconds ?? null,
    outcome: r.outcome,
    message: r.message ?? null,
    migrated: r.outcome === "aborted" ? false : (r.migrated ?? null),
    beforeMigrationAt: r.beforeMigrationAt ?? null,
    migrations: r.migrations ? r.migrations.length : null,
    steps: (r.steps ?? []).map((s) => ({
      step: s.step,
      status: s.status,
      seconds: s.seconds ?? null,
      detail: s.detail ?? null,
    })),
  };
}

export async function loadServerUpdates(db: DbExecutor, now: Date = new Date()): Promise<ServerUpdatesLive> {
  const [state] = await db.select().from(schema.updaterState).where(eq(schema.updaterState.id, 1)).limit(1);
  const health = state?.health ? healthSchema.safeParse(state.health) : null;
  const check = state?.lastCheck ? checkSchema.safeParse(state.lastCheck) : null;
  const h = health?.success ? health.data : null;
  const c = check?.success ? check.data : null;
  const version = h?.version ?? c?.current ?? null;

  const runs = await db
    .select({ run: schema.updateRuns, by: schema.users.name })
    .from(schema.updateRuns)
    .leftJoin(schema.users, eq(schema.users.id, schema.updateRuns.requestedBy))
    .orderBy(desc(schema.updateRuns.startedAt))
    .limit(HISTORY_ROWS);

  const [req] = await db
    .select()
    .from(schema.updaterRequests)
    .orderBy(desc(schema.updaterRequests.requestedAt))
    .limit(1);
  const args = (req?.args ?? {}) as { version?: unknown; at?: unknown };
  const result = (req?.result ?? null) as { message?: unknown } | null;
  const request: LiveRequest | null = req
    ? {
        id: req.id,
        command: req.command as UpdaterCommandName,
        version: typeof args.version === "string" ? args.version : null,
        at: typeof args.at === "string" ? args.at : null,
        requestedAt: req.requestedAt.toISOString(),
        sentAt: iso(req.sentAt),
        answeredAt: iso(req.answeredAt),
        waiting: req.answeredAt === null,
        ok: req.ok,
        errorCode: req.errorCode,
        message:
          !req.ok && result && typeof result.message === "string" ? result.message.slice(0, 500) : null,
      }
    : null;

  // A newer release is shown only while it is newer than what runs (a check from before an install is old news).
  const newer =
    c?.updateAvailable && c.latest.version !== version && (!version || newerThan(c.latest.version, version));

  return {
    agent: linkOf(state?.syncedAt ?? null, state?.syncError ?? null, now),
    syncedAt: iso(state?.syncedAt),
    version,
    previousVersion: state?.previousVersion ?? null,
    busy: h?.busy ?? false,
    lastCheckAt: iso(state?.lastCheckAt),
    latest:
      newer && c
        ? {
            version: c.latest.version,
            publishedAt: c.latest.publishedAt ?? null,
            notes: c.latest.notes,
            migrations: c.migrationsSinceCurrent?.length ?? c.latest.migrations?.length ?? 0,
            requiresReboot: c.latest.requiresReboot,
          }
        : null,
    next: newer && c ? (c.next ?? c.latest.version) : null,
    run: runOf(state?.run),
    reboot: {
      required: h?.reboot.required ?? false,
      packages: h?.reboot.packages ?? [],
      scheduledFor: h?.reboot.scheduledFor ?? null,
    },
    certificateUntil: h?.certificate?.notAfter ?? null,
    // `migrate` runs once at each start and stays finished (RUNBOOK_UPDATE step 10): not a service to watch.
    containers: (h?.containers ?? [])
      .filter((x) => x.service !== "migrate")
      .map((x) => ({
        service: x.service ?? "?",
        state: x.state,
        health: x.health,
      })),
    request,
    history: runs.map(({ run, by }) => ({
      id: run.runId,
      kind: run.kind as "install" | "rollback" | "reboot",
      version: run.version,
      fromVersion: run.fromVersion,
      startedAt: run.startedAt.toISOString(),
      seconds: run.seconds,
      outcome: run.outcome as HistoryOutcome,
      migrated: run.migrated,
      beforeMigrationAt: iso(run.beforeMigrationAt),
      by: by ?? null,
      message: run.message,
    })),
  };
}

/** "0.4.0" newer than "0.3.12". */
export function newerThan(a: string, b: string): boolean {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
