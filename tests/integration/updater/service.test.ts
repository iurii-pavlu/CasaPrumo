import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { withAudit, type AuditContext, type DbExecutor } from "@/server/audit";
import type { AgentAnswer, AgentCommand, AskAgent } from "@/server/updater/agent";
import {
  dailyUpdateCheck,
  processUpdaterRequests,
  requestUpdaterCommand,
  syncUpdater,
  UpdaterError,
} from "@/server/updater/service";
import { asOwner, inWorld } from "../installer/world";

// B-43b on a real PostgreSQL, as the app role with row-level security: the owner's
// command waits in updater_requests, the worker sends it to the agent (a fake here)
// and answers it; finished runs go into update_runs, the journal and Telegram once;
// the night check tells the owner about a new version once; nobody else reads any of it.

const NOW = new Date("2026-12-22T07:30:00Z");

// The notification step can be made to fail once, as when the worker stops mid-way.
const failNotification = vi.hoisted(() => ({ next: false }));
vi.mock("@/server/notifications/outbox", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/notifications/outbox")>();
  return {
    ...real,
    queueNotification: (...args: Parameters<typeof real.queueNotification>) => {
      if (failNotification.next) {
        failNotification.next = false;
        return Promise.reject(new Error("the worker stopped"));
      }
      return real.queueNotification(...args);
    },
  };
});

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

async function personOf(tx: DbExecutor, role: string) {
  const [row] = await rows<{ id: string; email: string }>(
    tx,
    sql`select id, email from users where role = ${role} and status = 'active' order by email limit 1`,
  );
  return row!;
}

const ownerContext = (id: string): AuditContext => ({
  actorType: "user",
  actorId: id,
  actorRole: "owner",
  channel: "web",
});

/** The owner asks, as the server action does after the password and 2FA. */
function ask(
  tx: DbExecutor,
  ownerId: string,
  command: "check" | "install" | "rollback" | "reboot",
  args = {},
) {
  return withAudit(tx, ownerContext(ownerId), async (inner, audit) => {
    await setRowScope(inner, rowScopeOf({ role: "owner", personId: ownerId }));
    return requestUpdaterCommand(inner, audit, ownerId, command, args, NOW);
  });
}

/** A fake agent: answers by command and records what it was sent. */
function fakeAgent(answers: Partial<Record<AgentCommand, AgentAnswer | (() => AgentAnswer)>>) {
  const sent: { command: AgentCommand; args: Record<string, unknown> }[] = [];
  const agent: AskAgent = async (command, args = {}) => {
    sent.push({ command, args });
    const answer = answers[command];
    if (!answer) return { ok: false, error: "UNKNOWN", message: "not scripted" };
    return typeof answer === "function" ? answer() : answer;
  };
  return { agent, sent };
}

const run = (patch: Record<string, unknown> = {}) => ({
  id: "0123456789abcdef",
  kind: "install",
  version: "0.4.0",
  from: "0.3.2",
  by: null,
  startedAt: "2026-12-22T07:20:00+00:00",
  endedAt: "2026-12-22T07:27:00+00:00",
  seconds: 420,
  outcome: "done",
  message: "Updated to 0.4.0",
  requiresReboot: false,
  ...patch,
});

const health = {
  agentVersion: "1",
  version: "0.4.0",
  images: {},
  containers: [{ service: "app", state: "running", health: "healthy", exitCode: 0 }],
  certificate: { domain: "painel.example.com", notAfter: "2027-03-01T12:00:00+00:00" },
  reboot: { required: false, packages: [] },
  busy: false,
  run: null,
  at: "2026-12-22T07:30:00+00:00",
};

const check = (version = "0.4.0") => ({
  ok: true as const,
  result: {
    current: "0.3.2",
    updateAvailable: true,
    checkedAt: "2026-12-22T07:30:00+00:00",
    latest: {
      version,
      tag: `v${version}`,
      publishedAt: "2026-12-21T10:00:00Z",
      notes: "## [0.4.0]\n- Calculadora",
      url: "https://github.com/x/y/releases/tag/v0.4.0",
      migrations: ["0026_updater"],
      requiresReboot: false,
      draft: false,
      prerelease: false,
    },
  },
});

describe("updater requests (B-43b)", () => {
  it("the owner asks, the worker sends it with the owner's e-mail and stores the answer", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const { id } = await ask(tx, owner.id, "install", { version: "0.4.0", sneaky: "x" });
      // One waiting command at a time.
      await expect(ask(tx, owner.id, "check")).rejects.toThrow(UpdaterError);
      const { agent, sent } = fakeAgent({
        install: { ok: true, result: { run: "0123456789abcdef", version: "0.4.0", from: "0.3.2" } },
        status: {
          ok: true,
          result: {
            busy: true,
            run: run({ outcome: "running", endedAt: null }),
            history: [],
            previous: null,
          },
        },
        health: { ok: true, result: health },
      });
      expect(await processUpdaterRequests(tx, agent, () => NOW)).toBe(1);
      expect(sent[0]).toEqual({ command: "install", args: { version: "0.4.0", by: owner.email } });
      const [request] = await rows<{
        ok: boolean;
        result: { run: string };
        sent_at: Date;
        answered_at: Date;
      }>(tx, sql`select ok, result, sent_at, answered_at from updater_requests where id = ${id}`);
      expect(request).toMatchObject({ ok: true, result: { run: "0123456789abcdef" } });
      // The state follows at once: the run is running.
      const [state] = await rows<{ run: { outcome: string } }>(tx, sql`select run from updater_state`);
      expect(state!.run.outcome).toBe("running");
      const journal = await rows<{ action: string; summary_ru: string }>(
        tx,
        sql`select action, summary_ru from audit_events where entity_type = 'updater_request' order by seq`,
      );
      expect(journal.map((e) => e.action)).toEqual(["update_install_requested", "updater_install_accepted"]);
      expect(journal[0]!.summary_ru).toContain("v0.4.0");
      // Nothing more to send.
      expect(await processUpdaterRequests(tx, agent, () => NOW)).toBe(0);
    });
  });

  it("a refused command is answered with the agent's code; a stale one is never sent", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const status = {
        ok: true as const,
        result: { busy: false, run: null, history: [], previous: { version: "0.3.2", replacedBy: "0.4.0" } },
      };
      const { agent, sent } = fakeAgent({
        rollback: { ok: false, error: "NOTHING", message: "nothing" },
        status,
        health: { ok: true, result: health },
      });
      await syncUpdater(tx, agent, NOW);
      sent.length = 0;
      await ask(tx, owner.id, "rollback", { version: "0.3.2" });
      await processUpdaterRequests(tx, agent, () => NOW);
      const [refused] = await rows<{ ok: boolean; error_code: string }>(
        tx,
        sql`select ok, error_code from updater_requests order by id desc limit 1`,
      );
      expect(refused).toEqual({ ok: false, error_code: "NOTHING" });
      await ask(tx, owner.id, "install", { version: "0.4.0" });
      const later = () => new Date(NOW.getTime() + 6 * 60_000);
      expect(await processUpdaterRequests(tx, agent, later)).toBe(0);
      expect(sent.map((s) => s.command)).toEqual(["status", "rollback"]);
      const [stale] = await rows<{ error_code: string }>(
        tx,
        sql`select error_code from updater_requests order by id desc limit 1`,
      );
      expect(stale!.error_code).toBe("EXPIRED");
      const dropped = await rows<{ action: string; result: string }>(
        tx,
        sql`select action, result from audit_events where action like 'updater_%_dropped'`,
      );
      expect(dropped).toEqual([{ action: "updater_install_dropped", result: "error" }]);
      // Without the agent on this server: answered NOT_SET_UP.
      await ask(tx, owner.id, "check");
      await processUpdaterRequests(
        tx,
        async () => ({ ok: false, error: "NOT_SET_UP", message: "-" }),
        () => NOW,
      );
      const [none] = await rows<{ error_code: string }>(
        tx,
        sql`select error_code from updater_requests order by id desc limit 1`,
      );
      expect(none!.error_code).toBe("NOT_SET_UP");
    });
  });

  it("a rollback goes only to the version the owner confirmed (S4)", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const statusWith = (previous: string | null) => ({
        ok: true as const,
        result: {
          busy: false,
          run: null,
          history: [],
          previous: previous ? { version: previous, replacedBy: "0.4.0" } : null,
        },
      });
      // The page was opened when 0.3.2 was kept; the screen's state says 0.3.1 now.
      const first = fakeAgent({ status: statusWith("0.3.1"), health: { ok: true, result: health } });
      await syncUpdater(tx, first.agent, NOW);
      await expect(ask(tx, owner.id, "rollback", { version: "0.3.2" })).rejects.toMatchObject({
        code: "STALE",
      });
      await expect(ask(tx, owner.id, "rollback", {})).rejects.toMatchObject({ code: "INVALID" });
      // Accepted for 0.3.1, but the agent's own target changed before it was sent: not sent.
      const { id } = await ask(tx, owner.id, "rollback", { version: "0.3.1" });
      const second = fakeAgent({
        status: statusWith("0.2.9"),
        rollback: { ok: true, result: { run: "0123456789abcdef", version: "0.2.9" } },
      });
      await processUpdaterRequests(tx, second.agent, () => NOW);
      expect(second.sent.map((s) => s.command)).toEqual(["status"]);
      const [answered] = await rows<{ ok: boolean; error_code: string }>(
        tx,
        sql`select ok, error_code from updater_requests where id = ${id}`,
      );
      expect(answered).toEqual({ ok: false, error_code: "PREVIOUS_CHANGED" });
      const [entry] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where action = 'updater_rollback_refused'`,
      );
      expect(entry!.summary_ru).toContain("v0.2.9");

      // T2: the server cannot be asked which version it keeps: not sent, and not "nothing to go back to".
      const { id: secondId } = await ask(tx, owner.id, "rollback", { version: "0.3.1" });
      const silent = fakeAgent({ status: { ok: false, error: "NO_ANSWER", message: "-" } });
      await processUpdaterRequests(tx, silent.agent, () => NOW);
      expect(silent.sent.map((s) => s.command)).toEqual(["status"]);
      const [notAsked] = await rows<{ ok: boolean; error_code: string }>(
        tx,
        sql`select ok, error_code from updater_requests where id = ${secondId}`,
      );
      expect(notAsked).toEqual({ ok: false, error_code: "STATUS_UNAVAILABLE" });
      const [why] = await rows<{ summary_ru: string; error_code: string }>(
        tx,
        sql`select summary_ru, error_code from audit_events where action = 'updater_rollback_refused' and entity_id = ${secondId}`,
      );
      expect(why!.summary_ru).toContain("не удалось спросить сервер");
      expect(why!.summary_ru).not.toContain("нет версии");
      expect(why!.error_code).toBe("NO_ANSWER");
    });
  });

  it("an accepted restart is followed at once: its time and cancel show without a reload (S2)", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      await ask(tx, owner.id, "reboot", { at: "now" });
      const { agent, sent } = fakeAgent({
        reboot: { ok: true, result: { scheduled: "now", inMinutes: 1, at: "2026-12-22T07:31:00+00:00" } },
        status: { ok: true, result: { busy: false, run: null, history: [], previous: null } },
        health: {
          ok: true,
          result: {
            ...health,
            reboot: { required: true, packages: [], scheduledFor: "2026-12-22T07:31:00+00:00" },
          },
        },
      });
      await processUpdaterRequests(tx, agent, () => NOW);
      expect(sent.map((s) => s.command)).toEqual(["reboot", "status", "health"]);
      const [state] = await rows<{ health: { reboot: { scheduledFor: string } } }>(
        tx,
        sql`select health from updater_state`,
      );
      expect(state!.health.reboot.scheduledFor).toBe("2026-12-22T07:31:00+00:00");
    });
  });

  it("a command sent without an answer is unknown, not refused, and the state is read at once", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      await ask(tx, owner.id, "install", { version: "0.4.0" });
      const { agent, sent } = fakeAgent({
        install: { ok: false, error: "NO_ANSWER", message: "no answer" },
        status: {
          ok: true,
          result: {
            busy: true,
            run: run({ outcome: "running", endedAt: null }),
            history: [],
            previous: null,
          },
        },
        health: { ok: true, result: health },
      });
      await processUpdaterRequests(tx, agent, () => NOW);
      expect(sent.map((s) => s.command)).toEqual(["install", "status", "health"]);
      const [entry] = await rows<{ action: string; summary_ru: string; error_code: string }>(
        tx,
        sql`select action, summary_ru, error_code from audit_events where action like 'updater_install_%'`,
      );
      expect(entry).toMatchObject({ action: "updater_install_unanswered", error_code: "NO_ANSWER" });
      expect(entry!.summary_ru).toContain("понятного ответа не пришло");
      expect(entry!.summary_ru).not.toContain("не принял");
      const [state] = await rows<{ run: { outcome: string } }>(tx, sql`select run from updater_state`);
      expect(state!.run.outcome).toBe("running");
    });
  });

  it("only the owner asks, in their own name, and only the owner reads", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "installer");
      const accountant = await personOf(tx, "accountant");
      // The accountant cannot ask either, nor the owner in someone else's name.
      for (const [role, personId, requestedBy] of [
        ["accountant", accountant.id, accountant.id],
        ["owner", owner.id, accountant.id],
      ] as const) {
        await expect(
          tx.transaction(async (sp) => {
            await setRowScope(sp, rowScopeOf({ role, personId }));
            await sp.execute(
              sql`insert into updater_requests (command, requested_by) values ('check', ${requestedBy})`,
            );
          }),
        ).rejects.toThrow();
      }
      await expect(
        tx.transaction(async (sp) => {
          await setRowScope(sp, rowScopeOf({ role: "installer", personId: manager.id }));
          await sp.execute(
            sql`insert into updater_requests (command, requested_by) values ('check', ${manager.id})`,
          );
        }),
      ).rejects.toThrow();
      await expect(
        tx.transaction(async (sp) => {
          await setRowScope(sp, rowScopeOf({ role: "owner", personId: owner.id }));
          await sp.execute(
            sql`insert into updater_requests (command, requested_by, ok) values ('check', ${owner.id}, true)`,
          );
        }),
      ).rejects.toThrow();
      await ask(tx, owner.id, "check");
      const seen = await tx.transaction(async (sp) => {
        await setRowScope(sp, rowScopeOf({ role: "installer", personId: manager.id }));
        return (await sp.execute<{ n: number }>(sql`select count(*)::int as n from updater_requests`))
          .rows[0]!.n;
      });
      expect(seen).toBe(0);
    });
  });
});

describe("updater sync and night check (B-43b)", () => {
  it("records each finished run once, journals it and tells the owner; failures are urgent", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const history = [
        run({ by: owner.email }),
        run({
          id: "fedcba9876543210",
          version: "0.5.0",
          from: "0.4.0",
          outcome: "rolled_back",
          migrated: true,
          beforeMigrationAt: "2026-12-22T07:21:00+00:00",
          message: "app unhealthy",
        }),
        {
          kind: "reboot",
          at: "now",
          inMinutes: 1,
          by: owner.email,
          startedAt: "2026-12-22T07:29:00+00:00",
          outcome: "scheduled",
        },
      ];
      const { agent } = fakeAgent({
        status: {
          ok: true,
          result: {
            busy: false,
            run: history[1],
            history,
            previous: { version: "0.3.2", replacedBy: "0.4.0" },
          },
        },
        health: { ok: true, result: health },
      });
      expect(await syncUpdater(tx, agent, NOW)).toEqual({ reached: true, newRuns: 3 });
      expect(await syncUpdater(tx, agent, NOW)).toEqual({ reached: true, newRuns: 0 });
      const runs = await rows<{
        run_id: string;
        outcome: string;
        requested_by: string | null;
        migrated: boolean | null;
        before_migration_at: string | null;
      }>(
        tx,
        sql`select run_id, outcome, requested_by, migrated, before_migration_at from update_runs order by started_at`,
      );
      expect(runs.map((r) => r.outcome)).toEqual(["done", "rolled_back", "scheduled"]);
      expect(runs[0]!.requested_by).toBe(owner.id);
      expect(runs[1]!.migrated).toBe(true);
      expect(new Date(runs[1]!.before_migration_at!).toISOString()).toBe("2026-12-22T07:21:00.000Z");
      // A run that does not say leaves it unknown.
      expect(runs[0]!.migrated).toBeNull();
      const journal = await rows<{ action: string; result: string; summary_ru: string }>(
        tx,
        sql`select action, result, summary_ru from audit_events where entity_type = 'update_run' order by seq`,
      );
      expect(journal.map((e) => [e.action, e.result])).toEqual([
        ["update_install", "ok"],
        ["update_install", "error"],
        ["server_reboot", "ok"],
      ]);
      expect(journal[1]!.summary_ru).toContain(
        "база уже изменена новой версией, автоматически не восстанавливается",
      );
      const told = await rows<{ event_type: string; urgent: boolean }>(
        tx,
        sql`select event_type, urgent from notification_outbox where entity_type = 'update_run' order by created_at, event_type`,
      );
      expect(told.map((t) => t.event_type).sort()).toEqual([
        "serverUpdate",
        "serverUpdate",
        "serverUpdateFailed",
      ]);
      expect(told.find((t) => t.event_type === "serverUpdateFailed")!.urgent).toBe(true);
      const [state] = await rows<{
        previous_version: string;
        health: { version: string };
        sync_error: string | null;
      }>(tx, sql`select previous_version, health, sync_error from updater_state`);
      expect(state).toMatchObject({
        previous_version: "0.3.2",
        health: { version: "0.4.0" },
        sync_error: null,
      });
    });
  });

  it("a stop between the run and its message loses neither: the next sync delivers both", async () => {
    await inWorld(async (tx) => {
      const failed = run({ outcome: "rolled_back", migrated: true, message: "app unhealthy" });
      const { agent } = fakeAgent({
        status: { ok: true, result: { busy: false, run: null, history: [failed], previous: null } },
        health: { ok: true, result: health },
      });
      failNotification.next = true;
      await expect(syncUpdater(tx, agent, NOW)).rejects.toThrow("the worker stopped");
      expect(await rows(tx, sql`select 1 from update_runs`)).toHaveLength(0);
      expect(await syncUpdater(tx, agent, NOW)).toEqual({ reached: true, newRuns: 1 });
      expect(await rows(tx, sql`select 1 from audit_events where entity_type = 'update_run'`)).toHaveLength(
        1,
      );
      const told = await rows<{ event_type: string }>(
        tx,
        sql`select event_type from notification_outbox where entity_type = 'update_run'`,
      );
      expect(told).toEqual([{ event_type: "serverUpdateFailed" }]);
    });
  });

  it("one history entry that does not fit does not stop the others", async () => {
    await inWorld(async (tx) => {
      const { agent } = fakeAgent({
        status: {
          ok: true,
          result: {
            busy: false,
            run: null,
            history: [
              { kind: "install", id: "broken" },
              run({ outcome: "failed", message: "x".repeat(4000), seconds: -5 }),
            ],
            previous: null,
          },
        },
        health: { ok: true, result: health },
      });
      expect(await syncUpdater(tx, agent, NOW)).toEqual({ reached: true, newRuns: 1 });
      const [row] = await rows<{ message: string; seconds: number }>(
        tx,
        sql`select message, seconds from update_runs`,
      );
      expect(row!.message).toHaveLength(2000);
      expect(row!.seconds).toBe(0);
    });
  });

  it("restarts: planned for later names the time, a cancellation is told, an abort did not touch the database", async () => {
    await inWorld(async (tx) => {
      const history = [
        {
          kind: "reboot",
          at: "2026-12-23T04:15:00-03:00",
          inMinutes: 1245,
          rebootAt: "2026-12-23T07:15:00+00:00",
          by: null,
          startedAt: "2026-12-22T07:00:00+00:00",
          outcome: "scheduled",
        },
        {
          kind: "reboot",
          at: "cancel",
          by: null,
          startedAt: "2026-12-22T07:10:00+00:00",
          outcome: "cancelled",
        },
        run({ id: "aaaaaaaaaaaaaaaa", outcome: "aborted", message: "Nothing was changed: backup" }),
      ];
      const { agent } = fakeAgent({
        status: { ok: true, result: { busy: false, run: null, history, previous: null } },
        health: { ok: true, result: health },
      });
      expect((await syncUpdater(tx, agent, NOW)).newRuns).toBe(3);
      const told = await rows<{ texts: { ru: string } }>(
        tx,
        sql`select texts from notification_outbox where entity_type = 'update_run' order by created_at, id`,
      );
      const texts = told.map((t) => t.texts.ru).join("\n");
      expect(texts).toContain("запланирована на 23.12 в 04:15");
      expect(texts).toContain("перезагрузка сервера отменена");
      expect(texts).not.toContain("перезагружается");
      const journal = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_type = 'update_run' order by seq`,
      );
      expect(journal.map((j) => j.summary_ru).join("\n")).not.toContain("неизвестно");
      const [aborted] = await rows<{ migrated: boolean | null }>(
        tx,
        sql`select migrated from update_runs where outcome = 'aborted'`,
      );
      expect(aborted!.migrated).toBe(false);
    });
  });

  it("after a restart from the panel, tells once that all services run, or what does not (§18.3)", async () => {
    await inWorld(async (tx) => {
      const minute = (bootedMinutesAgo: number) =>
        asOwner(tx, async () => {
          await tx.execute(sql`delete from server_metrics`);
          const ts = new Date(NOW.getTime() - 60_000);
          await tx.execute(
            sql`insert into server_metrics (resolution, ts, uptime_seconds) values ('minute', ${ts}, ${(bootedMinutesAgo - 1) * 60})`,
          );
        });
      const told = () =>
        rows<{ event_type: string; texts: { ru: string } }>(
          tx,
          sql`select event_type, texts from notification_outbox where entity_type = 'server_restart'`,
        );
      const reboot = (startedMinutesAgo: number, outcome = "scheduled") => ({
        kind: "reboot",
        at: outcome === "cancelled" ? "cancel" : "now",
        by: null,
        startedAt: new Date(NOW.getTime() - startedMinutesAgo * 60_000).toISOString(),
        outcome,
      });
      // The real list: the named services, and the migrate that finished at the start (not a problem).
      const stack = ["postgres", "backup-agent", "storage", "app", "worker", "caddy", "migrate"].map(
        (service) => ({
          service,
          state: service === "migrate" ? "exited" : "running",
          health: ["postgres", "backup-agent", "storage", "app"].includes(service) ? "healthy" : null,
          exitCode: 0,
        }),
      );
      const agentWith = (history: unknown[], containers: unknown[] = stack) =>
        fakeAgent({
          status: { ok: true, result: { busy: false, run: null, history, previous: null } },
          health: { ok: true, result: { ...health, containers } },
        }).agent;

      // Asked 20 minutes ago, the server has run for 30: not restarted yet.
      await minute(30);
      await syncUpdater(tx, agentWith([reboot(20)]), NOW);
      expect(await told()).toHaveLength(0);
      // Started again 5 minutes ago and every service runs: told once.
      await minute(5);
      await syncUpdater(tx, agentWith([reboot(20)]), NOW);
      await syncUpdater(tx, agentWith([reboot(20)]), NOW);
      const healthy = await told();
      expect(healthy).toHaveLength(1);
      expect(healthy[0]!.event_type).toBe("serverUpdate");
      // U1: the finished migrate does not spoil the report; it names the moment of the restart.
      expect(healthy[0]!.texts.ru).toMatch(
        /сервер перезагрузился \d\d\.\d\d в \d\d:\d\d, все сервисы работают \(панель v0\.4\.0\)/,
      );

      // A second restart: the worker is down. Within 10 minutes of the start, wait; after, urgent.
      const broken = stack.map((c) => (c.service === "worker" ? { ...c, state: "exited", exitCode: 1 } : c));
      await minute(4);
      await syncUpdater(tx, agentWith([reboot(20), reboot(15)], broken), NOW);
      expect(await told()).toHaveLength(1);
      await minute(12);
      await syncUpdater(tx, agentWith([reboot(20), reboot(15)], broken), NOW);
      const all = await told();
      expect(all).toHaveLength(2);
      const failed = all.find((t) => t.event_type === "serverUpdateFailed")!;
      expect(failed.texts.ru).toContain("не всё работает: worker (exited)");

      // U2: a service missing from the list is a problem, never «all work».
      await minute(12);
      await syncUpdater(
        tx,
        agentWith(
          [reboot(20), reboot(15), reboot(14)],
          stack.filter((c) => c.service !== "app" && c.service !== "caddy"),
        ),
        NOW,
      );
      const missing = (await told()).filter((t) => t.event_type === "serverUpdateFailed");
      expect(missing).toHaveLength(2);
      expect(missing.map((t) => t.texts.ru).join("\n")).toContain("app (—), caddy (—)");

      // A restart cancelled afterwards is not followed.
      await minute(3);
      await syncUpdater(
        tx,
        agentWith([reboot(20), reboot(15), reboot(14), reboot(10), reboot(9, "cancelled")]),
        NOW,
      );
      expect(await told()).toHaveLength(3);
    });
  });

  it("an old run is recorded quietly; an unreachable agent is noted", async () => {
    await inWorld(async (tx) => {
      const old = run({ startedAt: "2026-11-01T10:00:00+00:00", endedAt: "2026-11-01T10:07:00+00:00" });
      const { agent } = fakeAgent({
        status: { ok: true, result: { busy: false, run: null, history: [old], previous: null } },
        health: { ok: true, result: health },
      });
      expect((await syncUpdater(tx, agent, NOW)).newRuns).toBe(1);
      const told = await rows(tx, sql`select 1 from notification_outbox where entity_type = 'update_run'`);
      expect(told).toHaveLength(0);
      // A failure is told however old it is.
      const oldFailure = run({
        id: "bbbbbbbbbbbbbbbb",
        outcome: "rolled_back",
        migrated: false,
        startedAt: "2026-11-02T10:00:00+00:00",
        endedAt: "2026-11-02T10:07:00+00:00",
      });
      const { agent: later } = fakeAgent({
        status: { ok: true, result: { busy: false, run: null, history: [old, oldFailure], previous: null } },
        health: { ok: true, result: health },
      });
      expect((await syncUpdater(tx, later, NOW)).newRuns).toBe(1);
      expect(
        await rows(tx, sql`select 1 from notification_outbox where entity_type = 'update_run'`),
      ).toHaveLength(1);
      await syncUpdater(tx, async () => ({ ok: false, error: "AGENT_UNREACHABLE", message: "-" }), NOW);
      const [state] = await rows<{ sync_error: string }>(tx, sql`select sync_error from updater_state`);
      expect(state!.sync_error).toBe("AGENT_UNREACHABLE");
    });
  });

  it("the night check tells the owner about a new version once", async () => {
    await inWorld(async (tx) => {
      const { agent } = fakeAgent({ check: check("0.4.0") });
      expect(await dailyUpdateCheck(tx, agent, NOW)).toEqual({ checked: true, announced: "0.4.0" });
      expect(await dailyUpdateCheck(tx, agent, NOW)).toEqual({ checked: true, announced: null });
      const told = await rows<{ texts: { ru: string } }>(
        tx,
        sql`select texts from notification_outbox where event_type = 'serverUpdate' and entity_type = 'release'`,
      );
      expect(told).toHaveLength(1);
      expect(told[0]!.texts.ru).toContain("v0.4.0");
      // When a release in between changes the database, that one is named as the one to install.
      const between = check("0.6.0");
      const { agent: second } = fakeAgent({
        check: { ...between, result: { ...between.result, next: "0.5.0" } },
      });
      expect(await dailyUpdateCheck(tx, second, NOW)).toEqual({ checked: true, announced: "0.6.0" });
      const [latest] = await rows<{ texts: { ru: string } }>(
        tx,
        sql`select texts from notification_outbox where entity_type = 'release' and entity_id = '0.6.0'`,
      );
      expect(latest!.texts.ru).toContain("Сначала нужно установить v0.5.0");
      const [state] = await rows<{ last_check: { latest: { version: string } } }>(
        tx,
        sql`select last_check from updater_state`,
      );
      expect(state!.last_check.latest.version).toBe("0.6.0");
    });
  });
});
