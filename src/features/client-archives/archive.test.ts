import { describe, expect, it } from "vitest";
import { findArchives, type ArchiveListItem } from "./archive";

const archive = (clientId: string, ...labels: string[]): ArchiveListItem => ({
  clientId,
  erasedAt: "2026-12-28T12:00:00.000Z",
  keepUntil: "2031-12-28T12:00:00.000Z",
  destroyedAt: null,
  messages: 1,
  photos: 2,
  orders: labels.map((label) => ({
    label,
    createdAt: "2026-12-01T12:00:00.000Z",
    amountCents: 45_000,
    citySlug: "blumenau",
  })),
  openings: [],
});

describe("finding a closed archive by the number of an order (C-30c)", () => {
  const list = [archive("a", "#0142", "#0150"), archive("b", "#0014")];
  const ids = (typed: string) => findArchives(list, typed).map((a) => a.clientId);

  it("takes the number as the owner may type it", () => {
    expect(ids("#0142")).toEqual(["a"]);
    expect(ids("150")).toEqual(["a"]);
    expect(ids(" 0014 ")).toEqual(["b"]);
    expect(ids("14")).toEqual(["a", "b"]);
  });

  it("shows all for an empty field and none for a name", () => {
    expect(ids("  ")).toEqual(["a", "b"]);
    expect(ids("Zuleide")).toEqual([]);
  });
});
