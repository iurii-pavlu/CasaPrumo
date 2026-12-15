import { describe, expect, it } from "vitest";
import { diffOf } from "./diff";
import { canonicalJson, hashRow, type HashedRow } from "./hash";

const row: HashedRow = {
  seq: 1,
  id: "01940000-0000-7000-8000-000000000001",
  occurredAt: new Date("2026-12-15T15:00:00.123Z"),
  actorType: "user",
  actorId: "01940000-0000-7000-8000-0000000000aa",
  actorRole: "owner",
  section: "orders",
  entityType: "quote",
  entityId: "#0151",
  action: "update",
  channel: "web",
  summaryRu: "Iurii изменил сумму сметы: R$ 1.080 → R$ 1.180",
  diff: { totalCents: { before: 108_000, after: 118_000 } },
  requestId: "req-1",
  ip: "203.0.113.7",
  userAgent: "Mozilla/5.0",
  result: "ok",
  errorCode: null,
};

describe("canonicalJson", () => {
  it("sorts keys at every level, so jsonb key order does not matter", () =>
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}',
    ));
});

describe("hashRow", () => {
  it("is sha256 hex, stable, and depends on the previous hash", () => {
    const first = hashRow(null, row);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRow(null, { ...row })).toBe(first);
    expect(hashRow(first, row)).not.toBe(first);
  });

  it("changes when any stored field changes", () => {
    const base = hashRow(null, row);
    const changes: Partial<HashedRow>[] = [
      { seq: 2 },
      { summaryRu: "Iurii изменил сумму сметы: R$ 1.080 → R$ 1.280" },
      { diff: { totalCents: { before: 108_000, after: 128_000 } } },
      { occurredAt: new Date("2026-12-15T15:00:00.124Z") },
      { actorId: null },
      { ip: "203.0.113.8" },
      { result: "error", errorCode: "X" },
    ];
    for (const change of changes) expect(hashRow(null, { ...row, ...change })).not.toBe(base);
  });

  it("ignores key order inside diff", () =>
    expect(hashRow(null, { ...row, diff: { b: 1, a: 2 } })).toBe(
      hashRow(null, { ...row, diff: { a: 2, b: 1 } }),
    ));
});

describe("diffOf", () => {
  it("keeps only changed fields on update", () =>
    expect(
      diffOf(
        { totalCents: 108_000, status: "sent", updatedAt: new Date(1) },
        { totalCents: 118_000, status: "sent", updatedAt: new Date(2) },
      ),
    ).toEqual({ totalCents: { before: 108_000, after: 118_000 } }));

  it("has after only on create and before only on delete", () => {
    expect(diffOf(null, { name: "Ana" })).toEqual({ name: { after: "Ana" } });
    expect(diffOf({ name: "Ana" }, null)).toEqual({ name: { before: "Ana" } });
  });

  it("compares dates by instant", () =>
    expect(
      diffOf({ at: new Date("2026-12-15T00:00:00Z") }, { at: new Date("2026-12-15T00:00:00Z") }),
    ).toEqual({}));
});
