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
      /** The agent's code, or the worker's: NOT_SET_UP, AGENT_UNREACHABLE, BAD_ANSWER. */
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

/** Sends one command; never throws: an unreachable or garbled agent is an answer with an error code. */
export function agentClient(env: AgentEnv | null, timeoutMs = 30_000): AskAgent {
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
      const done = (answer: AgentAnswer) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(answer);
      };
      const socket = createConnection(env.socketPath);
      socket.setEncoding("utf8");
      socket.setTimeout(timeoutMs, () =>
        done({ ok: false, error: "AGENT_UNREACHABLE", message: "The updater agent did not answer in time" }),
      );
      socket.on("connect", () => socket.write(signRequest(env.secret, command, args)));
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
        done({
          ok: false,
          error: "AGENT_UNREACHABLE",
          message: `The updater agent cannot be reached (${error.code ?? "error"})`,
        }),
      );
      socket.on("end", () =>
        done({ ok: false, error: "BAD_ANSWER", message: "The agent closed without an answer" }),
      );
    });
}

// The parts of the agent's answers the panel uses, checked before they reach the database.

const isoOrNull = z.string().max(40).nullable().optional();

export const stepSchema = z.object({
  step: z.enum(["backup", "pull", "migrate", "restart", "health"]),
  status: z.enum(["pending", "running", "done", "failed"]),
  startedAt: isoOrNull,
  endedAt: isoOrNull,
  seconds: z.number().int().nonnegative().nullable().optional(),
  detail: z.string().max(500).nullable().optional(),
});

export const runSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{16}$/),
  kind: z.enum(["install", "rollback"]),
  version: z.string().max(20).nullable(),
  from: z.string().max(20).nullable().optional(),
  by: z.string().max(200).nullable().optional(),
  startedAt: z.string().max(40),
  endedAt: isoOrNull,
  seconds: z.number().int().nonnegative().nullable().optional(),
  outcome: z.enum(["running", "done", "rolled_back", "aborted", "failed"]),
  message: z.string().max(2000).nullable().optional(),
  migrated: z.boolean().nullable().optional(),
  requiresReboot: z.boolean().nullable().optional(),
  beforeMigrationAt: isoOrNull,
  migrations: z.array(z.string().max(80)).max(200).nullable().optional(),
  steps: z.array(stepSchema).max(10).optional(),
});
export type AgentRun = z.infer<typeof runSchema>;

const rebootEntrySchema = z.object({
  kind: z.literal("reboot"),
  at: z.string().max(40),
  inMinutes: z.number().int().optional(),
  by: z.string().max(200).nullable().optional(),
  startedAt: z.string().max(40),
  outcome: z.literal("scheduled"),
});

export const statusSchema = z.object({
  busy: z.boolean(),
  run: runSchema.nullable(),
  history: z.array(z.union([runSchema, rebootEntrySchema])).max(100),
  previous: z
    .object({ version: z.string().max(20).nullable().optional() })
    .passthrough()
    .nullable(),
});
export type AgentStatus = z.infer<typeof statusSchema>;

export const healthSchema = z.object({
  agentVersion: z.string().max(10),
  /** The running container's version, else what deploy/.env names. */
  version: z.string().max(20).nullable(),
  runningVersion: z.string().max(20).nullable().optional(),
  configuredVersion: z.string().max(20).nullable().optional(),
  containersError: z.string().max(1000).nullable().optional(),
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
