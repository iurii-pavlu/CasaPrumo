import { describe, expect, it, vi } from "vitest";
import type { DbExecutor } from "./audit/types";
import { checkHealth } from "./health";

const answering = { execute: vi.fn(async () => ({ rows: [{ "?column?": 1 }] })) } as unknown as DbExecutor;

describe("checkHealth (B-38a)", () => {
  it("the demo reads no database and is healthy", async () => {
    const database = vi.fn();
    expect(await checkHealth("demo", database)).toEqual({ ok: true, database: "skipped" });
    expect(database).not.toHaveBeenCalled();
  });

  it("is healthy when the database answers", async () => {
    expect(await checkHealth("db", async () => answering)).toEqual({ ok: true, database: "ok" });
  });

  it("is down when the pool cannot open or the query fails, and says why only in the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(
      await checkHealth("db", async () => {
        throw new Error("connect ECONNREFUSED");
      }),
    ).toEqual({ ok: false, database: "down" });
    const failing = {
      execute: async () => Promise.reject(new Error("terminating connection")),
    } as unknown as DbExecutor;
    expect(await checkHealth("db", async () => failing)).toEqual({ ok: false, database: "down" });
    expect(log).toHaveBeenCalledWith("[health] database check failed:", "connect ECONNREFUSED");
    log.mockRestore();
  });

  it("is down when the database does not answer in time", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const hanging = { execute: () => new Promise(() => {}) } as unknown as DbExecutor;
    const started = Date.now();
    expect(await checkHealth("db", async () => hanging, 50)).toEqual({ ok: false, database: "down" });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(log).toHaveBeenCalledWith("[health] database check failed:", "no answer within 50 ms");
    log.mockRestore();
  });
});
