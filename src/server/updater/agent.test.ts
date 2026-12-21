import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentClient, readAgentEnv, signRequest } from "./agent";
import { commandArgs, runTexts, UpdaterError } from "./service";

// B-43b: the worker's side of the updater agent's socket (deploy/updater/casaprumo-updater.py).

const SECRET = "a".repeat(64);
const dirs: string[] = [];
const servers: Server[] = [];
const children: ChildProcess[] = [];

afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  for (const c of children.splice(0)) c.kill();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "updater-"));
  dirs.push(dir);
  return dir;
}

/** A fake agent: answers each request line with `reply(request)`. */
async function fakeAgent(reply: (line: string) => string | null): Promise<string> {
  const path = join(scratch(), "agent.sock");
  const server = createServer((socket) => {
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      data += chunk;
      if (!data.includes("\n")) return;
      const answer = reply(data.trim());
      if (answer === null) return; // stays silent
      socket.end(answer);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return path;
}

describe("signRequest", () => {
  it("signs command, time, nonce and the arguments as the agent checks them", () => {
    const line = signRequest(SECRET, "install", { version: "0.2.0" }, 1_766_000_000_000, "ab".repeat(16));
    expect(line.endsWith("\n")).toBe(true);
    const request = JSON.parse(line);
    expect(request).toMatchObject({
      cmd: "install",
      args: '{"version":"0.2.0"}',
      ts: 1_766_000_000,
      nonce: "ab".repeat(16),
    });
    const mac = createHmac("sha256", SECRET)
      .update(`install\n1766000000\n${"ab".repeat(16)}\n{"version":"0.2.0"}`)
      .digest("hex");
    expect(request.mac).toBe(mac);
    // A random nonce each time.
    expect(JSON.parse(signRequest(SECRET, "status", {})).nonce).not.toBe(
      JSON.parse(signRequest(SECRET, "status", {})).nonce,
    );
  });

  it("reads the two settings, or none", () => {
    expect(readAgentEnv({ UPDATER_SOCKET_PATH: "/run/x.sock", UPDATER_SHARED_SECRET: SECRET })).toEqual({
      socketPath: "/run/x.sock",
      secret: SECRET,
    });
    expect(readAgentEnv({ UPDATER_SOCKET_PATH: "/run/x.sock", UPDATER_SHARED_SECRET: " " })).toBeNull();
    expect(readAgentEnv({})).toBeNull();
  });
});

describe("agentClient", () => {
  it("returns the agent's answer, or an error code it never throws", async () => {
    const path = await fakeAgent((line) =>
      JSON.parse(line).cmd === "status"
        ? JSON.stringify({ ok: true, result: { busy: false } }) + "\n"
        : JSON.stringify({ ok: false, error: "BUSY", message: "busy" }) + "\n",
    );
    const ask = agentClient({ socketPath: path, secret: SECRET });
    expect(await ask("status")).toEqual({ ok: true, result: { busy: false } });
    expect(await ask("install", { version: "0.2.0" })).toEqual({ ok: false, error: "BUSY", message: "busy" });
    expect(await agentClient(null)("status")).toMatchObject({ ok: false, error: "NOT_SET_UP" });
    expect(
      await agentClient({ socketPath: join(scratch(), "none.sock"), secret: SECRET })("status"),
    ).toMatchObject({
      ok: false,
      error: "AGENT_UNREACHABLE",
    });
  });

  it("treats garbage, a silent agent and an unknown shape as errors", async () => {
    const garbage = await fakeAgent(() => "not json\n");
    expect(await agentClient({ socketPath: garbage, secret: SECRET })("status")).toMatchObject({
      error: "BAD_ANSWER",
    });
    const shape = await fakeAgent(() => JSON.stringify({ ok: "yes" }) + "\n");
    expect(await agentClient({ socketPath: shape, secret: SECRET })("status")).toMatchObject({
      error: "BAD_ANSWER",
    });
    const silent = await fakeAgent(() => null);
    expect(await agentClient({ socketPath: silent, secret: SECRET }, 200)("status")).toMatchObject({
      error: "AGENT_UNREACHABLE",
    });
  });
});

// The real agent, when Python 3 is here (CI, the server; a Windows PC may skip it).
const python = spawnSync("python3", ["--version"]).status === 0 ? "python3" : null;

describe.skipIf(!python)("against the real Python agent", () => {
  it("accepts the worker's signature and refuses a wrong one", async () => {
    const dir = scratch();
    mkdirSync(join(dir, "panel", "deploy"), { recursive: true });
    writeFileSync(join(dir, "panel", "deploy", "compose.yml"), "services: {}\n");
    writeFileSync(
      join(dir, "panel", "deploy", ".env"),
      "CP_APP_IMAGE=ghcr.io/x/casaprumo-app:0.3.1@sha256:" + "0".repeat(64) + "\n",
    );
    const socketPath = join(dir, "run", "agent.sock");
    writeFileSync(
      join(dir, "config"),
      [
        `PANEL_DIR=${join(dir, "panel")}`,
        `SHARED_SECRET=${SECRET}`,
        `SOCKET=${socketPath}`,
        `SOCKET_GID=${process.getgid?.() ?? 0}`,
        `STATE_DIR=${join(dir, "state")}`,
        `LOG_FILE=${join(dir, "agent.log")}`,
        "DOCKER=false",
      ].join("\n"),
    );
    const child = spawn(python!, ["deploy/updater/casaprumo-updater.py", join(dir, "config")], {
      stdio: "ignore",
    });
    children.push(child);
    for (let i = 0; i < 100 && !existsSync(socketPath); i += 1) await new Promise((r) => setTimeout(r, 50));
    const ask = agentClient({ socketPath, secret: SECRET });
    expect(await ask("status")).toMatchObject({ ok: true, result: { busy: false, run: null } });
    expect(await ask("health")).toMatchObject({ ok: true, result: { version: "0.3.1", containers: [] } });
    expect(await ask("install", { version: "0.3.1" })).toMatchObject({ ok: false, error: "INVALID" });
    expect(await agentClient({ socketPath, secret: "b".repeat(64) })("status")).toMatchObject({
      ok: false,
      error: "DENIED",
    });
  }, 20_000);
});

describe("commandArgs", () => {
  it("keeps only checked arguments", () => {
    expect(commandArgs("install", { version: "1.2.3", extra: "x" })).toEqual({ version: "1.2.3" });
    expect(commandArgs("reboot", { at: "now" })).toEqual({ at: "now" });
    expect(commandArgs("reboot", { at: "cancel" })).toEqual({ at: "cancel" });
    expect(commandArgs("reboot", { at: "2026-12-22T04:15:00-03:00" })).toEqual({
      at: "2026-12-22T04:15:00-03:00",
    });
    expect(commandArgs("check", { anything: 1 })).toEqual({});
    for (const [command, args] of [
      ["install", { version: "latest" }],
      ["install", {}],
      ["reboot", { at: "04:15" }],
      ["reboot", { at: "2026-12-22T04:15:00" }],
    ] as const)
      expect(() => commandArgs(command, args)).toThrow(UpdaterError);
  });
});

describe("runTexts", () => {
  const base = {
    runId: "0123456789abcdef",
    kind: "install" as const,
    version: "0.4.0",
    fromVersion: "0.3.2",
    by: null,
    startedAt: new Date(),
    endedAt: new Date(),
    seconds: 420,
    message: null,
    migrated: false as boolean | null,
    beforeMigrationAt: null,
    requiresReboot: false,
    steps: [],
  };

  it("tells the owner what happened, urgent when it failed", () => {
    expect(runTexts({ ...base, outcome: "done" })).toMatchObject({ event: "serverUpdate" });
    expect(runTexts({ ...base, outcome: "done" }).texts.ru).toContain("обновлена до v0.4.0");
    expect(runTexts({ ...base, outcome: "done", requiresReboot: true }).texts.ru).toContain("перезагрузка");
    const rolled = runTexts({ ...base, outcome: "rolled_back", migrated: true });
    expect(rolled.event).toBe("serverUpdateFailed");
    expect(rolled.texts.ru).toContain("База уже изменена");
    expect(rolled.texts.ru).toContain("сама не делает");
    expect(rolled.texts["pt-BR"]).toContain("O banco já foi alterado");
    expect(runTexts({ ...base, outcome: "rolled_back", migrated: null }).texts.ru).toContain(
      "Не удалось узнать",
    );
    expect(runTexts({ ...base, outcome: "rolled_back", migrated: false }).texts.ru).not.toContain("баз");
    expect(runTexts({ ...base, outcome: "aborted" }).texts.ru).toContain("до изменений");
    expect(runTexts({ ...base, outcome: "failed" }).texts.ru).toContain("Проверьте её сейчас");
    expect(runTexts({ ...base, kind: "reboot", outcome: "scheduled" }).event).toBe("serverUpdate");
  });
});
