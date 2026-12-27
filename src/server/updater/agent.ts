/**
 * The worker's side of the updater agent's socket (B-43b, docs/adr/0015-updater-agent.md,
 * deploy/updater/casaprumo-updater.py): one signed JSON line per connection, one JSON line back.
 * Only the worker mounts the socket (deploy/compose.yml); the app never calls this.
 */
import { createHmac, randomBytes } from "node:crypto";
import { createConnection } from "node:net";
import { z } from "zod";

export type AgentCommand = "check" | "install" | "rollback" | "reboot" | "health" | "status";

export type AgentAnswer =
  | { ok: true; result: unknown }
  | {
      ok: false;
      /**
       * The agent's code, or the worker's: NOT_SET_UP, AGENT_UNREACHABLE (not sent), BAD_ANSWER, or
       * NO_ANSWER (sent, but no answer came: the agent may have accepted it).
       */
      error: string;
      message: string;
    };

/** What a request carries; `mac` signs the rest (the agent checks it before anything else). */
export function signRequest(
  secret: string,
  command: AgentCommand,
  args: Record<string, unknown>,
  now: number = Date.now(),
  nonce: string = randomBytes(16).toString("hex"),
): string {
  const body = JSON.stringify(args);
  const ts = Math.floor(now / 1000);
  const mac = createHmac("sha256", secret).update(`${command}\n${ts}\n${nonce}\n${body}`).digest("hex");
  return JSON.stringify({ cmd: command, args: body, ts, nonce, mac }) + "\n";
}

const answerSchema = z.union([
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.string().max(40), message: z.string().max(2000) }),
]);

const MAX_ANSWER = 512 * 1024;

export interface AgentEnv {
  socketPath: string;
  secret: string;
}

/** UPDATER_SOCKET_PATH and UPDATER_SHARED_SECRET, or null when the server has no agent. */
export function readAgentEnv(env: Record<string, string | undefined> = process.env): AgentEnv | null {
  const socketPath = env.UPDATER_SOCKET_PATH?.trim();
  const secret = env.UPDATER_SHARED_SECRET?.trim();
  if (!socketPath || !secret) return null;
  return { socketPath, secret };
}

export type AskAgent = (command: AgentCommand, args?: Record<string, unknown>) => Promise<AgentAnswer>;

/**
 * How long to wait for each command's answer. Before answering, `check` may fetch the repository's
 * tags (up to 5 minutes) and ask GitHub; `install` asks GitHub and reads the containers.
 */
export const AGENT_TIMEOUTS: Record<AgentCommand, number> = {
  check: 360_000,
  install: 120_000,
  rollback: 90_000,
  reboot: 60_000,
  health: 45_000,
  status: 20_000,
};

/**
 * Sends one command; never throws: an unreachable or garbled agent is an answer with an error code.
 * Once the request is written, a missing answer is NO_ANSWER, never a refusal.
 */
export function agentClient(
  env: AgentEnv | null,
  timeouts: Partial<Record<AgentCommand, number>> = {},
): AskAgent {
  return (command, args = {}) =>
    new Promise((resolve) => {
      if (!env) {
        resolve({
          ok: false,
          error: "NOT_SET_UP",
          message: "The updater agent is not set up on this server",
        });
        return;
      }
      let data = "";
      let settled = false;
      let written = false;
      const noAnswer = (why: string): AgentAnswer => ({
        ok: false,
        error: "NO_ANSWER",
        message: `The updater agent got the command but ${why}; it may be running`,
      });
      const done = (answer: AgentAnswer) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(answer);
      };
      const socket = createConnection(env.socketPath);
      socket.setEncoding("utf8");
      socket.setTimeout(timeouts[command] ?? AGENT_TIMEOUTS[command], () =>
        done(
          written
            ? noAnswer("did not answer in time")
            : { ok: false, error: "AGENT_UNREACHABLE", message: "The updater agent did not answer in time" },
        ),
      );
      socket.on("connect", () => {
        written = true;
        socket.write(signRequest(env.secret, command, args));
      });
      socket.on("data", (chunk: string) => {
        data += chunk;
        if (data.length > MAX_ANSWER)
          done({ ok: false, error: "BAD_ANSWER", message: "The answer is too long" });
        const end = data.indexOf("\n");
        if (end < 0) return;
        try {
          const parsed = answerSchema.safeParse(JSON.parse(data.slice(0, end)));
          done(
            parsed.success
              ? (parsed.data as AgentAnswer)
              : { ok: false, error: "BAD_ANSWER", message: "The agent's answer has an unknown shape" },
          );
        } catch {
          done({ ok: false, error: "BAD_ANSWER", message: "The agent's answer is not JSON" });
        }
      });
      socket.on("error", (error: NodeJS.ErrnoException) =>
        done(
          written
            ? noAnswer(`the connection broke (${error.code ?? "error"})`)
            : {
                ok: false,
                error: "AGENT_UNREACHABLE",
                message: `The updater agent cannot be reached (${error.code ?? "error"})`,
              },
        ),
      );
      socket.on("end", () => done(noAnswer("closed without an answer")));
    });
}

// The parts of the agent's answers the panel uses, checked before they reach the database.

const isoOrNull = z.string().max(40).nullable().optional();

/** A text the agent writes freely (Docker's and git's output): cut to `max`, never refused. */
const clipped = (max: number) =>
  z.string().transform((raw) => {
    // PostgreSQL cannot store NUL in text or jsonb, and Docker's output may carry one.
    const text = raw.replaceAll("\u0000", "");
    return text.length > max ? text.slice(0, max - 1) + "…" : text;
  });

/** A duration: never negative (the clock may be corrected during a run). */
const duration = z
  .number()
  .int()
  .transform((n) => Math.max(0, n))
  .nullable()
  .optional();

export const stepSchema = z.object({
  step: z.enum(["backup", "pull", "migrate", "restart", "health"]),
  status: z.enum(["pending", "running", "done", "failed"]),
  startedAt: isoOrNull,
  endedAt: isoOrNull,
  seconds: duration,
  detail: clipped(500).nullable().optional(),
});

export const runSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{16}$/),
  kind: z.enum(["install", "rollback"]),
  version: z.string().max(20).nullable(),
  from: z.string().max(20).nullable().optional(),
  by: z.string().max(200).nullable().optional(),
  startedAt: z.string().max(40),
  endedAt: isoOrNull,
  seconds: duration,
  outcome: z.enum(["running", "done", "rolled_back", "aborted", "failed"]),
  message: clipped(2000).nullable().optional(),
  migrated: z.boolean().nullable().optional(),
  requiresReboot: z.boolean().nullable().optional(),
  beforeMigrationAt: isoOrNull,
  migrations: z.array(z.string().max(80)).max(200).nullable().optional(),
  steps: z.array(stepSchema).max(10).optional(),
});
export type AgentRun = z.infer<typeof runSchema>;

export const rebootEntrySchema = z.object({
  kind: z.literal("reboot"),
  /** `now`, the ISO time asked for, or `cancel`. */
  at: z.string().max(40),
  inMinutes: z.number().int().optional(),
  /** When the restart happens (UTC), for a scheduled one. */
  rebootAt: isoOrNull,
  by: z.string().max(200).nullable().optional(),
  startedAt: z.string().max(40),
  outcome: z.enum(["scheduled", "cancelled"]),
});
export type AgentRebootEntry = z.infer<typeof rebootEntrySchema>;

const historyEntrySchema = z.union([runSchema, rebootEntrySchema]);

/** The frame of `status`; the run and each history entry are read one by one (`readStatus`). */
const statusFrameSchema = z.object({
  busy: z.boolean(),
  run: z.unknown(),
  history: z.array(z.unknown()).max(200),
  previous: z
    .object({
      version: z.string().max(20).nullable().optional(),
      replacedBy: z.string().max(20).nullable().optional(),
    })
    .passthrough()
    .nullable(),
});

export interface AgentStatus {
  busy: boolean;
  run: AgentRun | null;
  history: (AgentRun | AgentRebootEntry)[];
  previous: { version?: string | null; replacedBy?: string | null } | null;
  /** History entries (and a current run) that did not fit and were left out. */
  skipped: number;
}

/**
 * The agent's `status`, or null when its frame is wrong. One entry that does not fit is left out
 * and counted, so it cannot stop every other run from being recorded.
 */
export function readStatus(raw: unknown): AgentStatus | null {
  const frame = statusFrameSchema.safeParse(raw);
  if (!frame.success) return null;
  let skipped = 0;
  const history: AgentStatus["history"] = [];
  for (const entry of frame.data.history) {
    const parsed = historyEntrySchema.safeParse(entry);
    if (parsed.success) history.push(parsed.data);
    else skipped += 1;
  }
  let run: AgentRun | null = null;
  if (frame.data.run !== null && frame.data.run !== undefined) {
    const parsed = runSchema.safeParse(frame.data.run);
    if (parsed.success) run = parsed.data;
    else skipped += 1;
  }
  return { busy: frame.data.busy, run, history, previous: frame.data.previous, skipped };
}

export const healthSchema = z.object({
  agentVersion: z.string().max(10),
  /** The running container's version, else what deploy/.env names. */
  version: z.string().max(20).nullable(),
  runningVersion: z.string().max(20).nullable().optional(),
  configuredVersion: z.string().max(20).nullable().optional(),
  containersError: clipped(1000).nullable().optional(),
  containers: z
    .array(
      z.object({
        service: z.string().max(40).nullable(),
        state: z.string().max(20).nullable(),
        health: z.string().max(20).nullable(),
      }),
    )
    .max(30),
  certificate: z.object({ domain: z.string().max(253), notAfter: z.string().max(40).nullable() }).nullable(),
  reboot: z.object({
    required: z.boolean(),
    packages: z.array(z.string().max(100)).max(50),
    scheduledFor: z.string().max(40).nullable().optional(),
  }),
  busy: z.boolean(),
});
export type AgentHealth = z.infer<typeof healthSchema>;

export const checkSchema = z.object({
  current: z.string().max(20).nullable(),
  updateAvailable: z.boolean(),
  /** The release to install next: the latest, unless one in between changes the database. */
  next: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .nullable()
    .optional(),
  migrationsSinceCurrent: z.array(z.string().max(80)).max(200).nullable().optional(),
  checkedAt: z.string().max(40),
  latest: z.object({
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    publishedAt: z.string().max(40).nullable().optional(),
    notes: z.string().max(20000),
    url: z.string().max(300).nullable().optional(),
    migrations: z.array(z.string().max(80)).max(200).nullable(),
    requiresReboot: z.boolean(),
  }),
});
export type AgentCheck = z.infer<typeof checkSchema>;
