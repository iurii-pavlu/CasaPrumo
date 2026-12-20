import { describe, expect, it } from "vitest";
import { bossErrorText } from "./worker";

describe("pg-boss errors in the worker's log", () => {
  it("names plain objects and keeps errors' messages", () => {
    expect(bossErrorText(new Error("connection terminated"))).toBe("connection terminated");
    expect(bossErrorText({ code: "ECONNREFUSED", port: 5432 })).toBe('{"code":"ECONNREFUSED","port":5432}');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(bossErrorText(circular)).toBe("[object Object]");
  });

  it("never lets a database password through", () => {
    const text = bossErrorText({
      connectionString: "postgresql://casaprumo:s3cr3t-pass@postgres:5432/casaprumo",
      password: "s3cr3t-pass",
    });
    expect(text).not.toContain("s3cr3t-pass");
    expect(text).toContain("postgresql://casaprumo:***@postgres:5432/casaprumo");
    expect(bossErrorText(new Error("failed for postgres://u:p4ss@db/x"))).toBe(
      "failed for postgres://u:***@db/x",
    );
  });
});
