import { mkdtempSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { AgentShell } from "./agent-shell";
import { DockerComposeDriver, localBackupDriver } from "./docker-driver";

/**
 * A stand-in for docker/postgres/agent speaking the same frames (the real one is tested with Go
 * where the image builds, and end to end in CI's production stack). Commands are played, not run.
 */
function frame(kind: string, payload: Buffer | string = ""): Buffer {
  const body = Buffer.from(payload);
  const header = Buffer.alloc(5);
  header.write(kind, 0, "latin1");
  header.writeUInt32BE(body.length, 1);
  return Buffer.concat([header, body]);
}

interface Seen {
  argv: string[][];
  stops: string[];
}

function fakeAgent(): { path: string; seen: Seen; close: () => Promise<void> } {
  const path =
    process.platform === "win32"
      ? `\\\\.\\pipe\\cp-agent-test-${process.pid}-${Math.random().toString(36).slice(2)}`
      : join(mkdtempSync(join(tmpdir(), "cp-agent-")), "agent.sock");
  const seen: Seen = { argv: [], stops: [] };
  const server: Server = createServer((socket: Socket) => {
    let pending = Buffer.alloc(0);
    let argv: string[] | null = null;
    const input: Buffer[] = [];
    let done = false;
    const end = (status: object) => {
      done = true;
      socket.end(frame("X", JSON.stringify(status)));
    };
    socket.on("close", () => {
      if (!done && argv) seen.stops.push(`gone:${argv[0]}`);
    });
    socket.on("error", () => undefined);
    socket.on("data", (data: Buffer) => {
      pending = Buffer.concat([pending, data]);
      while (pending.length >= 5) {
        const size = pending.readUInt32BE(1);
        if (pending.length < 5 + size) return;
        const kind = String.fromCharCode(pending[0]);
        const payload = pending.subarray(5, 5 + size);
        pending = pending.subarray(5 + size);
        if (kind === "R") {
          argv = (JSON.parse(payload.toString()) as { argv: string[] }).argv;
          seen.argv.push(argv);
          if (argv[0] === "echo") {
            socket.write(frame("O", argv.slice(1).join(" ") + "\n"));
            end({ code: 0 });
          } else if (argv[0] === "fail") {
            socket.write(frame("e", "ERROR: 2026/12/20 10:00:00.000 nothing here\n"));
            end({ code: 3 });
          } else if (argv[0] === "missing") end({ error: 'exec: "missing": executable file not found' });
          else if (argv[0] === "killed") end({ signal: "terminated" });
        } else if (kind === "I") input.push(Buffer.from(payload));
        else if (kind === "E" && argv?.[0] === "cat") {
          const all = Buffer.concat(input);
          for (let i = 0; i < all.length; i += 65536) socket.write(frame("O", all.subarray(i, i + 65536)));
          end({ code: 0 });
        } else if (kind === "E" && !done && argv?.[0] !== "hang") end({ code: 0 });
        else if (kind === "K" && argv) {
          seen.stops.push(`asked:${argv[0]}`);
          end({ signal: "terminated" });
        }
      }
    });
  });
  server.listen(path);
  return { path, seen, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

async function collect(stream: Readable): Promise<string> {
  let out = "";
  for await (const chunk of stream) out += chunk.toString();
  return out;
}

function waitClose(child: { once: (event: string, listener: (...args: unknown[]) => void) => unknown }) {
  return new Promise<unknown[]>((resolve) => child.once("close", (...args) => resolve(args)));
}

const agents: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(agents.splice(0).map((agent) => agent.close()));
});

function start() {
  const agent = fakeAgent();
  agents.push(agent);
  return agent;
}

describe("AgentShell", () => {
  it("gives standard output and the exit code like a child process", async () => {
    const agent = start();
    const child = new AgentShell(agent.path).spawn(["echo", "a", "b"]);
    child.stdin.end();
    child.stderr.resume();
    const [out, closed] = await Promise.all([collect(child.stdout), waitClose(child)]);
    expect(out).toBe("a b\n");
    expect(closed).toEqual([0, null]);
    expect(agent.seen.argv).toEqual([["echo", "a", "b"]]);
  });

  it("streams standard input in frames and its output back, several MB each way", async () => {
    const agent = start();
    const child = new AgentShell(agent.path).spawn(["cat"]);
    const big = Buffer.alloc(3_000_000, "x");
    child.stdin.end(big);
    child.stderr.resume();
    const [out] = await Promise.all([collect(child.stdout), waitClose(child)]);
    expect(out.length).toBe(big.length);
    expect(child.exitCode).toBe(0);
  });

  it("reports a command the agent could not start, and one ended by a signal", async () => {
    const agent = start();
    const missing = new AgentShell(agent.path).spawn(["missing"]);
    const error = await new Promise<Error>((resolve) => missing.once("error", resolve));
    expect(error.message).toMatch(/could not run missing: exec/);
    const killed = new AgentShell(agent.path).spawn(["killed"]);
    killed.stdin.end();
    killed.stdout.resume();
    killed.stderr.resume();
    expect(await waitClose(killed)).toEqual([null, "terminated"]);
  });

  it("says plainly when the agent is not there", async () => {
    const child = new AgentShell(join(tmpdir(), "no-agent-here.sock")).spawn(["echo"]);
    const error = await new Promise<Error>((resolve) => child.once("error", resolve));
    expect(error.message).toMatch(/backup agent does not answer at .*backup-agent service running/);
  });

  it("stops the command on kill() and on an aborted signal (the agent sees the worker go)", async () => {
    const agent = start();
    const asked = new AgentShell(agent.path).spawn(["hang"]);
    asked.stdout.resume();
    asked.stderr.resume();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked.kill()).toBe(true);
    expect(await waitClose(asked)).toEqual([null, "terminated"]);

    const controller = new AbortController();
    const aborted = new AgentShell(agent.path).spawn(["hang"], controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const error = new Promise<Error>((resolve) => aborted.once("error", resolve));
    controller.abort();
    expect((await error).name).toBe("AbortError");
    for (let i = 0; i < 50 && !agent.seen.stops.includes("gone:hang"); i += 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(agent.seen.stops).toEqual(["asked:hang", "gone:hang"]);
  });
});

describe("DockerComposeDriver over the backup agent", () => {
  it("is what the worker gets when BACKUP_AGENT_SOCKET is set, and Docker otherwise", () => {
    const viaAgent = localBackupDriver({ BACKUP_AGENT_SOCKET: "/run/cp-backup/agent.sock" });
    expect((viaAgent as unknown as { shell: AgentShell }).shell.socketPath).toBe("/run/cp-backup/agent.sock");
    expect((localBackupDriver({}) as unknown as { shell: unknown }).shell).toBeNull();
  });

  it("runs commands through the agent and passes on WAL-G's error line", async () => {
    const agent = start();
    const driver = new DockerComposeDriver({ shell: new AgentShell(agent.path) });
    expect(await driver.listFiles("/backups/pg")).toEqual([]);
    expect(agent.seen.argv[0].slice(0, 2)).toEqual(["sh", "-c"]);
    expect(agent.seen.argv[0].at(-1)).toBe("/backups/pg");

    const failing = new DockerComposeDriver({
      shell: { spawn: (_argv, signal) => new AgentShell(agent.path).spawn(["fail"], signal) },
    });
    await expect(failing.listBase()).rejects.toThrow("wal-g backup-list failed: ERROR: nothing here");
  });

  it("refuses to replace the database without Docker (the server's runbook does it)", async () => {
    const agent = start();
    const driver = new DockerComposeDriver({ shell: new AgentShell(agent.path) });
    await expect(
      driver.restoreDatabase(
        "/backups/offsite-restore",
        { backup: "base_000000010000000000000003", timeline: 1, highest: 1 },
        null,
      ),
    ).rejects.toThrow(/RUNBOOK_RESTORE/);
    expect(agent.seen.argv).toEqual([]);
  });
});
