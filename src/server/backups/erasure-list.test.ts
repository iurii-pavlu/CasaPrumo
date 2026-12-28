import { describe, expect, it } from "vitest";
import {
  archiveFolder,
  archiveUntil,
  ERASED_FOLDER,
  erasedHere,
  foldersOfErasure,
  inFolders,
  isPracticeCopy,
  panelOf,
  readErasureList,
  saveErasure,
  type ErasedFolders,
  type ErasurePanel,
} from "./erasure-list";
import { MemoryOffsiteStore } from "./offsite-store";

// C-30b, docs/LGPD.md «Backups»: the list of erased clients outside the database.

const CLIENT = "01a2b934-365a-73a5-b7db-000000000001";
const JOB = "jobs/01a2b934-365a-73a5-b7db-000000000002/";
const QUOTE = "quotes/01a2b934-365a-73a5-b7db-000000000003/";
const KEY = `erasures/${CLIENT}.json`;
const erasedAt = new Date("2027-01-10T12:00:00Z");
const later = new Date("2027-01-11T12:00:00Z");

const SERVER: ErasurePanel = { database: "7449", panel: panelOf("https://painel.example.com") };
const PC: ErasurePanel = { database: "7449", panel: panelOf("http://localhost:3000") };

describe("the list of erased clients in the offsite bucket", () => {
  it("holds random ids, a time and which panel, nothing else", async () => {
    const store = new MemoryOffsiteStore();
    expect(await saveErasure(store, SERVER, { clientId: CLIENT, erasedAt, folders: [JOB] })).toMatchObject({
      changed: true,
    });
    expect([...store.objects.keys()]).toEqual([KEY]);
    expect(JSON.parse(store.objects.get(KEY)!.toString())).toEqual({
      clientId: CLIENT,
      folders: [JOB],
      archived: false,
      erasedOn: [{ database: "7449", panel: SERVER.panel, erasedAt: "2027-01-10T12:00:00.000Z" }],
    });
    expect(SERVER.panel).toMatch(/^[0-9a-f]{16}$/);
    expect(await readErasureList(store, SERVER)).toEqual({
      entries: [{ clientId: CLIENT, folders: [JOB], archived: false, erasedOn: [{ ...SERVER, erasedAt }] }],
      unreadable: [],
      unexpected: [],
      checkedAt: null,
    });
  });

  it("keeps the first time and every folder it ever knew, and writes nothing when nothing is new", async () => {
    const store = new MemoryOffsiteStore();
    await saveErasure(store, SERVER, { clientId: CLIENT, erasedAt, folders: [QUOTE] });
    await saveErasure(store, SERVER, { clientId: CLIENT, erasedAt: later, folders: [JOB] });
    const { entries } = await readErasureList(store, SERVER);
    expect(entries).toEqual([
      { clientId: CLIENT, folders: [JOB, QUOTE], archived: false, erasedOn: [{ ...SERVER, erasedAt }] },
    ]);
    const again = { clientId: CLIENT, erasedAt: later, folders: [JOB] };
    expect(await saveErasure(store, SERVER, again)).toMatchObject({ changed: false });
    expect(store.puts).toBe(2);
    // That there was an archive is written once and stays, whatever a restored database knows.
    expect(await saveErasure(store, SERVER, { ...again, archived: true })).toMatchObject({ changed: true });
    expect(await saveErasure(store, SERVER, again)).toMatchObject({
      changed: false,
      entry: { archived: true },
    });
  });

  it("knows which panel an erasure is from: a copy on a PC never speaks for the server", async () => {
    const store = new MemoryOffsiteStore();
    await saveErasure(store, PC, { clientId: CLIENT, erasedAt, folders: [JOB] });
    const onPc = (await readErasureList(store, SERVER)).entries[0]!;
    expect(erasedHere(onPc, SERVER)).toBeNull();
    expect(erasedHere(onPc, PC)).toEqual(erasedAt);
    expect(erasedHere(onPc, { ...PC, database: "1234" })).toBeNull();

    // Erased on the server too, later: from then on it counts there, with the server's own time.
    await saveErasure(store, SERVER, { clientId: CLIENT, erasedAt: later, folders: [JOB] });
    const both = (await readErasureList(store, SERVER)).entries[0]!;
    expect(erasedHere(both, SERVER)).toEqual(later);
    expect(erasedHere(both, { database: "7449", panel: panelOf("https://outro.example.com") })).toBeNull();
    // The other way round it does: people erased on the server are erased in a trial restore as well.
    expect(erasedHere({ ...both, erasedOn: [{ ...SERVER, erasedAt }] }, PC)).toEqual(erasedAt);
  });

  it("knows a PC copy of a server's database by the server's own list", async () => {
    const store = new MemoryOffsiteStore();
    store.objects.set("erasures/list-7449-local.json", Buffer.from("{}"));
    expect(await isPracticeCopy(store, PC)).toBe(false);
    store.objects.set(`erasures/list-7449-${SERVER.panel}.json`, Buffer.from("{}"));
    expect(await isPracticeCopy(store, PC)).toBe(true);
    expect(await isPracticeCopy(store, SERVER)).toBe(false);
    expect(await isPracticeCopy(store, { ...PC, database: "1234" })).toBe(false);
  });

  it("says when it was last compared with this panel's database", async () => {
    const store = new MemoryOffsiteStore();
    const note = (key: string, body: string) =>
      store.objects.set(`erasures/list-${key}.json`, Buffer.from(body));
    note("1234-local", JSON.stringify({ checkedAt: later }));
    note("7449-local", JSON.stringify({ checkedAt: later }));
    expect((await readErasureList(store, SERVER)).checkedAt).toBeNull();
    note(`7449-${SERVER.panel}`, "{");
    expect((await readErasureList(store, SERVER)).checkedAt).toBeNull();
    note(`7449-${SERVER.panel}`, JSON.stringify({ checkedAt: erasedAt }));
    expect(await readErasureList(store, SERVER)).toMatchObject({ checkedAt: erasedAt, unexpected: [] });
  });

  const on = [{ ...SERVER, erasedAt }];
  it.each([
    ["not JSON", "{"],
    ["null", "null"],
    ["another client's", JSON.stringify({ clientId: JOB, folders: [], erasedOn: on })],
    ["of no panel", JSON.stringify({ clientId: CLIENT, folders: [], erasedOn: [] })],
    ["without a time", JSON.stringify({ clientId: CLIENT, folders: [], erasedOn: [SERVER] })],
    [
      "with a folder that is not a visit's or a quote's",
      JSON.stringify({ clientId: CLIENT, folders: ["audit/"], erasedOn: on }),
    ],
  ])("names an entry that cannot be read (%s), reads the rest, and writes it anew", async (_what, body) => {
    const store = new MemoryOffsiteStore();
    const other = CLIENT.replace(/1$/, "9");
    await saveErasure(store, SERVER, { clientId: other, erasedAt, folders: [QUOTE] });
    store.objects.set(KEY, Buffer.from(body));
    store.objects.set("erasures/notes.txt", Buffer.from("x"));
    const list = await readErasureList(store, SERVER);
    expect(list.entries.map((e) => e.clientId)).toEqual([other]);
    expect(list).toMatchObject({ unreadable: [CLIENT], unexpected: ["erasures/notes.txt"] });
    await saveErasure(store, SERVER, { clientId: CLIENT, erasedAt, folders: [JOB] });
    expect((await readErasureList(store, SERVER)).unreadable).toEqual([]);
  });

  it("fails when the bucket does not answer: that is not an empty list", async () => {
    const store = new MemoryOffsiteStore();
    await saveErasure(store, SERVER, { clientId: CLIENT, erasedAt, folders: [JOB] });
    store.get = () => Promise.reject(new Error("timeout"));
    await expect(readErasureList(store, SERVER)).rejects.toThrow("timeout");
  });

  it("counts the five years of an archive to the day, as the database does", () => {
    expect(archiveUntil(new Date("2026-12-28T15:14:42.123Z"))).toEqual(new Date("2031-12-28T15:14:42.123Z"));
    // 29 February: 2033 has none, and PostgreSQL answers the 28th.
    expect(archiveUntil(new Date("2028-02-29T23:59:59Z"))).toEqual(new Date("2033-02-28T23:59:59Z"));
    expect(archiveFolder(CLIENT)).toBe(`archive/${CLIENT}/`);
    expect(() => archiveFolder("../jobs")).toThrow();
  });

  it("says of each erasure what is never copied, what goes offsite now and what a restore leaves out", () => {
    const of = (archive: Date | null, offsiteDone: boolean) => {
      const sets: ErasedFolders = { never: new Set(), sweep: new Set(), leaveOut: new Set() };
      foldersOfErasure(sets, { clientId: CLIENT, folders: [JOB, QUOTE], archive, offsiteDone }, later);
      return Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, [...(v as Set<string>)]]));
    };
    const all = [JOB, QUOTE];
    expect(of(null, false)).toEqual({ never: all, sweep: all, leaveOut: all });
    // With an archive the copies of the visits stay until it is offsite, and a restore brings them back.
    const until = archiveUntil(erasedAt);
    expect(of(until, false)).toEqual({ never: all, sweep: [], leaveOut: [QUOTE] });
    expect(of(until, true)).toEqual({ never: all, sweep: all, leaveOut: [QUOTE] });
    // Its day has come: nothing of the client is copied, kept or restored.
    const over = [...all, archiveFolder(CLIENT)];
    expect(of(erasedAt, false)).toEqual({ never: over, sweep: over, leaveOut: over });
  });

  it("matches a file by its whole folder", () => {
    const folders = new Set([JOB]);
    expect(inFolders(`${JOB}before/a.webp`, folders)).toBe(true);
    expect(inFolders(`${JOB.slice(0, -1)}9/a.webp`, folders)).toBe(false);
    expect(inFolders("jobs", folders)).toBe(false);
    expect(ERASED_FOLDER.test(JOB)).toBe(true);
    expect(ERASED_FOLDER.test("jobs/")).toBe(false);
    expect(ERASED_FOLDER.test(`${JOB}../`)).toBe(false);
  });
});
