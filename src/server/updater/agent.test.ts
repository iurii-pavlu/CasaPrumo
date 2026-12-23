import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentClient, readStatus, readAgentEnv, signRequest } from "./agent";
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
    // Once the command is written, silence is not a refusal: it may be running.
    const silent = await fakeAgent(() => null);
    expect(
      await agentClient({ socketPath: silent, secret: SECRET }, { install: 200 })("install", {
        version: "0.2.0",
      }),
    ).toMatchObject({ error: "NO_ANSWER" });
  });
});

describe("readStatus", () => {
  const run = {
    id: "0123456789abcdef",
    kind: "install",
    version: "0.2.0",
    startedAt: "2026-12-22T07:20:00+00:00",
    outcome: "failed",
  };
  it("leaves out an entry that does not fit and cuts long texts", () => {
    const status = readStatus({
      busy: false,
      run: { ...run, outcome: "strange" },
      history: [
        { ...run, message: "x".repeat(5000), seconds: -30 },
        { ...run, id: "1111111111111111", message: "docker\u0000said" },
        { kind: "install", id: "nope" },
        { kind: "reboot", at: "cancel", startedAt: "2026-12-22T08:00:00+00:00", outcome: "cancelled" },
      ],
      previous: null,
    });
    expect(status).not.toBeNull();
    expect(status!.skipped).toBe(2);
    expect(status!.run).toBeNull();
    expect(status!.history).toHaveLength(3);
    expect((status!.history[1] as { message: string }).message).toBe("dockersaid");
    const first = status!.history[0] as { message: string; seconds: number };
    expect(first.message).toHaveLength(2000);
    expect(first.seconds).toBe(0);
    expect(readStatus({ busy: "no" })).toBeNull();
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

  it("says when the report after a restart comes, also in quiet hours (B-43 review)", () => {
    const quiet = { from: "21:00", to: "07:00" };
    // 14:00 in São Paulo: the report comes within minutes.
    const day = runTexts(
      { ...base, kind: "reboot", outcome: "scheduled", rebootAt: new Date("2026-12-22T17:00:00Z") },
      quiet,
    ).texts;
    expect(day.ru).toContain("Если через 15 минут после перезагрузки не придёт отчёт");
    expect(day.ru).not.toContain("тихие часы");
    // 04:15 in São Paulo: only a problem is told at once; the good report waits until 07:00.
    const night = runTexts(
      { ...base, kind: "reboot", outcome: "scheduled", rebootAt: new Date("2026-12-23T07:15:00Z") },
      quiet,
    ).texts;
    expect(night.ru).toContain("Это тихие часы: о проблеме сообщу сразу");
    expect(night.ru).toContain("придёт 23.12 в 07:00");
    expect(night.ru).toContain("Если до 23.12 в 07:15 отчёта нет");
    expect(night.ru).not.toContain("через 15 минут");
    expect(night["pt-BR"]).toContain("chega 23/12 às 07:00");
    // A restart now, at 22:30, in the owner's own quiet hours (22:00–06:00).
    const now = runTexts(
      { ...base, kind: "reboot", outcome: "scheduled", startedAt: new Date("2026-12-23T01:30:00Z") },
      { from: "22:00", to: "06:00" },
    ).texts;
    expect(now.ru).toContain("сервер перезагружается по вашей команде");
    expect(now.ru).toContain("придёт 23.12 в 06:00");
  });

  it("says what happened to the database where it matters, and nowhere else", () => {
    // The worst case: the rollback did not finish either, and the database had changed.
    const failed = runTexts({ ...base, outcome: "failed", migrated: true }).texts;
    expect(failed.ru).toContain("Проверьте её сейчас");
    expect(failed.ru).toContain("База уже изменена");
    expect(failed.ru).toContain("RUNBOOK_RESTORE");
    expect(failed["pt-BR"]).toContain("O banco já foi alterado");
    expect(runTexts({ ...base, outcome: "failed", migrated: null }).texts.ru).toContain("Не удалось узнать");
    // An abort changed nothing, whatever an older agent left in `migrated`.
    const aborted = runTexts({ ...base, outcome: "aborted", migrated: null }).texts.ru;
    expect(aborted).toContain("Панель и база работают как раньше");
    expect(aborted).not.toContain("Не удалось узнать");
    // A manual rollback runs no migrations: nothing is said about the database.
    const rollback = runTexts({ ...base, kind: "rollback", outcome: "failed", migrated: null }).texts.ru;
    expect(rollback).toContain("возврат к прошлой версии");
    expect(rollback).not.toContain("баз");
  });

  it("names the time of a restart planned for later, and its cancellation", () => {
    const later = runTexts({
      ...base,
      kind: "reboot",
      outcome: "scheduled",
      rebootAt: new Date("2026-12-23T07:15:00Z"),
    }).texts;
    expect(later.ru).toContain("запланирована на 23.12 в 04:15");
    expect(later["pt-BR"]).toContain("programado para 23/12 às 04:15");
    expect(later.ru).not.toContain("перезагружается");
    expect(runTexts({ ...base, kind: "reboot", outcome: "scheduled" }).texts.ru).toContain("перезагружается");
    expect(runTexts({ ...base, kind: "reboot", outcome: "cancelled" }).texts.ru).toContain("отменена");
  });
});
