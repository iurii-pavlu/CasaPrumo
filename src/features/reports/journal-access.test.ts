import { describe, expect, it } from "vitest";
import { backupRuns } from "@/demo/backups";
import * as journalModule from "@/demo/journal";
import { auditEvents } from "@/demo/journal";
import { roles } from "@/lib/permissions";
import { backupRunsFor, journalFor } from "./journal-access";

describe("journal and backups access (docs/BACKEND.md §7, §8.1)", () => {
  it("gives every row to the owner and none to any other role", () => {
    for (const role of roles) {
      const owner = role === "owner";
      expect(journalFor(role), role).toHaveLength(owner ? auditEvents.length : 0);
      expect(backupRunsFor(role), role).toHaveLength(owner ? backupRuns.length : 0);
    }
  });
});

describe("journal is append-only (docs/BACKEND.md §8.1)", () => {
  it("exports the events and nothing that edits or deletes them", () => {
    const functions = Object.entries(journalModule).filter(([, v]) => typeof v === "function");
    expect(functions).toEqual([]);
  });

  it("refuses to change or remove a record, a diff line or a backup run", () => {
    const event = auditEvents.find((e) => e.diff?.length)!;
    expect(Object.isFrozen(auditEvents)).toBe(true);
    expect(() => {
      (event as { result: string }).result = "error";
    }).toThrow(TypeError);
    expect(() => {
      (event.diff![0].after as { ru: string }).ru = "x";
    }).toThrow(TypeError);
    expect(() => (auditEvents as unknown as unknown[]).pop()).toThrow(TypeError);
    expect(() => {
      (backupRuns[0] as { status: string }).status = "failed";
    }).toThrow(TypeError);
  });
});
