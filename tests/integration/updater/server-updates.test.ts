import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rowScopeOf, setRowScope, type RowScope } from "@/server/access/rows";
import { withAudit, type DbExecutor } from "@/server/audit";
import { loadServerUpdates } from "@/server/repositories/db/server-updates";
import type { AgentAnswer, AgentCommand, AskAgent } from "@/server/updater/agent";
import { requestUpdaterCommand, syncUpdater } from "@/server/updater/service";
import { asOwner, inWorld } from "../installer/world";

// B-43b-2 on a real PostgreSQL, as the app role: Settings → «Сервер и обновления»
// reads what the worker copied from the agent, the history and the owner's newest
// command; nobody but the owner reads any of it.

const NOW = new Date("2026-12-22T07:30:00Z");

async function personOf(tx: DbExecutor, role: string) {
  return asOwner(tx, async () => {
    const { rows } = await tx.execute<{ id: string; name: string }>(
      sql`select id, name from users where role = ${role} and status = 'active' order by email limit 1`,
    );
    return rows[0]!;
  });
}

const as = <T>(tx: DbExecutor, scope: RowScope, fn: (inner: DbExecutor) => Promise<T>) =>
  tx.transaction(async (inner) => {
    await setRowScope(inner, scope);
    return fn(inner);
  });

const agentOf =
  (answers: Partial<Record<AgentCommand, AgentAnswer>>): AskAgent =>
  async (command) =>
    answers[command] ?? { ok: false, error: "UNKNOWN", message: "-" };

const failed = {
  id: "fedcba9876543210",
  kind: "install",
  version: "0.5.0",
  from: "0.4.0",
  by: null,
  startedAt: "2026-12-22T07:00:00+00:00",
  endedAt: "2026-12-22T07:09:00+00:00",
  seconds: 540,
  outcome: "rolled_back",
  message: "The new version was unhealthy: app is running (unhealthy). Back on 0.4.0",
  migrated: true,
  beforeMigrationAt: "2026-12-22T07:02:00+00:00",
  migrations: ["0028_x"],
  steps: [
    { step: "backup", status: "done", seconds: 60, detail: "files copy is off (no offsite storage set up)" },
    { step: "pull", status: "done", seconds: 40 },
    { step: "migrate", status: "done", seconds: 20 },
    { step: "restart", status: "done", seconds: 30 },
    { step: "health", status: "failed", seconds: 300, detail: "app is running (unhealthy)" },
  ],
};

const health = {
  agentVersion: "2",
  version: "0.4.0",
  containers: [
    { service: "app", state: "running", health: "healthy" },
    { service: "worker", state: "running", health: null },
    { service: "migrate", state: "exited", health: null },
  ],
  certificate: { domain: "painel.example.com", notAfter: "2027-03-01T12:00:00+00:00" },
  reboot: { required: true, packages: ["linux-image-6.8"], scheduledFor: null },
  busy: false,
};

const check = {
  current: "0.4.0",
  updateAvailable: true,
  next: "0.5.1",
  migrationsSinceCurrent: ["0028_x"],
  checkedAt: "2026-12-22T07:20:00+00:00",
  latest: {
    version: "0.6.0",
    publishedAt: "2026-12-21T10:00:00Z",
    notes: "## [0.6.0]\n- Calculadora",
    url: null,
    migrations: ["0028_x", "0029_y"],
    requiresReboot: false,
  },
};

describe("Settings → Server with the database (B-43b-2)", () => {
  it("the owner reads the agent's state, the failed run with its database note, the history and the newest command", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const agent = agentOf({
        status: {
          ok: true,
          result: {
            busy: false,
            run: failed,
            history: [failed],
            previous: { version: "0.3.2", replacedBy: "0.4.0" },
          },
        },
        health: { ok: true, result: health },
      });
      await syncUpdater(tx, agent, NOW);
      // The last check and the owner's command, as the worker and the action write them.
      await asOwner(tx, () =>
        tx.execute(
          sql`update updater_state set last_check = ${JSON.stringify(check)}::jsonb, last_check_at = ${NOW}`,
        ),
      );
      await withAudit(
        tx,
        { actorType: "user", actorId: owner.id, actorRole: "owner", channel: "web" },
        async (inner, audit) => {
          await setRowScope(inner, rowScopeOf({ role: "owner", personId: owner.id }));
          await requestUpdaterCommand(inner, audit, owner.id, "install", { version: "0.5.1" }, NOW);
        },
      );

      const u = await as(tx, rowScopeOf({ role: "owner", personId: owner.id }), (inner) =>
        loadServerUpdates(inner, new Date(NOW.getTime() + 30_000)),
      );
      expect(u.agent).toBe("ok");
      expect(u.version).toBe("0.4.0");
      expect(u.previousVersion).toBe("0.3.2");
      expect(u.latest).toMatchObject({ version: "0.6.0", migrations: 1 });
      expect(u.next).toBe("0.5.1");
      expect(u.reboot).toEqual({ required: true, packages: ["linux-image-6.8"], scheduledFor: null });
      expect(u.certificateUntil).toBe("2027-03-01T12:00:00+00:00");
      // T3: the finished migrate is not a service to watch.
      expect(u.containers.map((c) => c.service)).toEqual(["app", "worker"]);
      expect(u.run).toMatchObject({ outcome: "rolled_back", migrated: true, migrations: 1 });
      expect(u.run!.steps.find((s) => s.step === "health")).toMatchObject({ status: "failed" });
      expect(u.request).toMatchObject({ command: "install", version: "0.5.1", waiting: true });
      expect(u.history).toHaveLength(1);
      expect(u.history[0]).toMatchObject({ outcome: "rolled_back", migrated: true, by: null });
      expect(u.history[0]!.beforeMigrationAt).toBe("2026-12-22T07:02:00.000Z");

      // A minute later than three without a sync: the panel no longer knows the agent's state.
      const later = await as(tx, rowScopeOf({ role: "owner", personId: owner.id }), (inner) =>
        loadServerUpdates(inner, new Date(NOW.getTime() + 4 * 60_000)),
      );
      expect(later.agent).toBe("unreachable");
    });
  });

  it("without an agent on the server the screen says so; nobody else reads anything", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const installer = await personOf(tx, "installer");
      const empty = await as(tx, rowScopeOf({ role: "owner", personId: owner.id }), (inner) =>
        loadServerUpdates(inner, NOW),
      );
      expect(empty).toMatchObject({ agent: "never", version: null, run: null, request: null, history: [] });
      await syncUpdater(tx, async () => ({ ok: false, error: "NOT_SET_UP", message: "-" }), NOW);
      const none = await as(tx, rowScopeOf({ role: "owner", personId: owner.id }), (inner) =>
        loadServerUpdates(inner, NOW),
      );
      expect(none.agent).toBe("not_set_up");
      const theirs = await as(tx, rowScopeOf({ role: "installer", personId: installer.id }), (inner) =>
        loadServerUpdates(inner, NOW),
      );
      expect(theirs).toMatchObject({ agent: "never", history: [], request: null });
    });
  });
});
