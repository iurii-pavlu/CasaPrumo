import { createHash } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { databaseUrl, errorCodeOf, rolledBack } from "./helpers";

// docs/BACKEND.md §8.1: the app's database role has INSERT/SELECT only on audit_events,
// and no role can change or remove a journal row.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
afterAll(() => pool.end());

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

async function append(client: pg.PoolClient, prevHash: string | null, hash: string): Promise<string> {
  const { rows } = await client.query(
    `insert into audit_events (actor_type, section, action, channel, summary_ru, prev_hash, hash, occurred_at)
     values ('system', 'settings', 'update', 'web', 'Тест журнала', $1, $2, '2026-12-15T15:00:00Z')
     returning id`,
    [prevHash, hash],
  );
  return rows[0].id;
}

describe("audit_events as the app role", () => {
  it("appends and reads", () =>
    rolledBack(pool, async (client) => {
      await client.query("set local role casaprumo_app");
      const id = await append(client, null, sha("first"));
      const { rows } = await client.query("select summary_ru from audit_events where id = $1", [id]);
      expect(rows[0].summary_ru).toBe("Тест журнала");
    }));

  it.each([
    ["UPDATE", "update audit_events set summary_ru = 'изменено'"],
    ["DELETE", "delete from audit_events"],
    ["TRUNCATE", "truncate audit_events"],
  ])("has no %s right", (_, sql) =>
    rolledBack(pool, async (client) => {
      await client.query("set local role casaprumo_app");
      await append(client, null, sha("first"));
      expect(await errorCodeOf(client, sql)).toBe("42501");
    }),
  );
});

describe("audit_events as the table owner", () => {
  it.each([
    ["UPDATE", "update audit_events set summary_ru = 'изменено'"],
    ["DELETE", "delete from audit_events"],
    ["TRUNCATE", "truncate audit_events"],
  ])("is refused %s by the trigger", (_, sql) =>
    rolledBack(pool, async (client) => {
      await append(client, null, sha("first"));
      expect(await errorCodeOf(client, sql)).toBe("42501");
    }),
  );
});

describe("audit_events rows", () => {
  it("get São Paulo wall-clock time from occurred_at", () =>
    rolledBack(pool, async (client) => {
      const id = await append(client, null, sha("first"));
      const { rows } = await client.query(
        "select to_char(local_time, 'YYYY-MM-DD HH24:MI') as t from audit_events where id = $1",
        [id],
      );
      expect(rows[0].t).toBe("2026-12-15 12:00");
    }));

  it("form one chain: one first row, never two rows after the same one", () =>
    rolledBack(pool, async (client) => {
      await client.query("set local role casaprumo_app");
      await append(client, null, sha("a"));
      await append(client, sha("a"), sha("b"));
      const insert = `insert into audit_events (actor_type, section, action, channel, summary_ru, prev_hash, hash)
                      values ('system', 'settings', 'update', 'web', 'x', $1, $2)`;
      expect(await errorCodeOf(client, insert, [null, sha("c")])).toBe("23505");
      expect(await errorCodeOf(client, insert, [sha("a"), sha("d")])).toBe("23505");
    }));

  it("need a sha256 hex hash and an error code exactly on errors", () =>
    rolledBack(pool, async (client) => {
      const base = `insert into audit_events (actor_type, section, action, channel, summary_ru, hash, result, error_code)
                    values ('user', 'auth', 'login_failed', 'web', 'x', $1, $2, $3)`;
      expect(await errorCodeOf(client, base, ["not-a-hash", "ok", null])).toBe("23514");
      expect(await errorCodeOf(client, base, [sha("e"), "error", null])).toBe("23514");
      expect(await errorCodeOf(client, base, [sha("e"), "error", "BAD_PASSWORD"])).toBeNull();
    }));
});
