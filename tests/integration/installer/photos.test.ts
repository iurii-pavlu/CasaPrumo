import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openJobPhoto } from "@/server/installer/photos";
import {
  asOwner,
  codeOf,
  inWorld,
  journalOf,
  photo,
  photoStorage,
  preparedPhoto,
  readyToFinish,
  run,
} from "./world";

// B-21b on a real PostgreSQL, as the app role with row-level security: the
// installer's photos before and after the work are stored (file row, S3
// object, count, journal) only on their own job and only while it may take
// them, and a photo opens only for someone who may see its job.

describe("job photos (B-21b)", () => {
  it("stores a photo before Start and after it, with its file, count and journal entry", async () => {
    await inWorld(async (tx, w) => {
      const before = await photo(tx, w.installerA, w.jobA, "before");
      expect(before.job.photosBefore).toBe(1);
      expect(before.job.photos).toEqual([{ id: before.fileId, kind: "before" }]);
      expect(await codeOf(photo(tx, w.installerA, w.jobA, "after"))).toBe("NOT_STARTED");

      await run(tx, w.installerA, w.jobA, { type: "start" });
      const after = await photo(tx, w.installerA, w.jobA, "after");
      expect(after.job.photosAfter).toBe(1);
      expect(after.job.photos?.map((p) => p.kind)).toEqual(["before", "after"]);

      const files = await asOwner(tx, async () => {
        const { rows } = await tx.execute<{
          id: string;
          kind: string;
          s3_key: string;
          mime: string;
          exif_stripped: boolean;
          uploaded_by: string;
        }>(
          sql`select id, kind, s3_key, mime, exif_stripped, uploaded_by from files
              where entity_type = 'job' and entity_id = ${w.jobA} order by created_at, id`,
        );
        return rows;
      });
      expect(files).toHaveLength(2);
      for (const file of files) {
        expect(file).toMatchObject({ mime: "image/webp", exif_stripped: true, uploaded_by: w.installerA });
        expect(file.s3_key).toBe(`jobs/${w.jobA}/${file.kind}/${file.id}.webp`);
        expect(await photoStorage.get(file.s3_key)).toEqual(preparedPhoto.bytes);
      }
      expect(await journalOf(tx, w.jobA)).toEqual([
        "jobs/photo_recorded/phone",
        "jobs/job_start/phone",
        "jobs/photo_recorded/phone",
      ]);
      // The phone's reload shows the same photos (Today reads them with the job).
      const progress = await run(tx, w.installerA, w.jobA, { type: "check", item: "vacuum", checked: true });
      expect(progress.job.photos).toHaveLength(2);
    });
  });

  it("refuses another installer's job, a finished job and a photo past the limit", async () => {
    await inWorld(async (tx, w) => {
      expect(await codeOf(photo(tx, w.installerB, w.jobA, "before"))).toBe("JOB_NOT_FOUND");

      await readyToFinish(tx, w.installerA, w.jobA);
      await run(tx, w.installerA, w.jobA, { type: "finish" });
      expect(await codeOf(photo(tx, w.installerA, w.jobA, "after"))).toBe("ALREADY_FINISHED");
      expect(await codeOf(photo(tx, w.installerA, w.jobA, "before"))).toBe("ALREADY_FINISHED");

      await asOwner(tx, () => tx.execute(sql`update jobs set photos_before = 50 where id = ${w.jobB}`));
      expect(await codeOf(photo(tx, w.installerB, w.jobB, "before"))).toBe("TOO_MANY_PHOTOS");
    });
  });

  it("opens a photo for its installer and the office, never for another installer", async () => {
    await inWorld(async (tx, w) => {
      const { fileId } = await photo(tx, w.installerA, w.jobA, "before");
      const { owner, manager } = await asOwner(tx, async () => {
        const ownerRow = await tx.execute<{ id: string }>(
          sql`select id from users where role = 'owner' limit 1`,
        );
        const managerRow = await tx.execute<{ id: string }>(
          sql`insert into users (name, email, role, status) values ('Gerente Teste', 'gerente@test.example', 'manager', 'active') returning id`,
        );
        return { owner: ownerRow.rows[0], manager: managerRow.rows[0] };
      });

      const open = (reader: { role: "installer" | "owner" | "manager"; personId: string }, job = w.jobA) =>
        openJobPhoto(tx, photoStorage, reader, job, fileId);
      expect((await open({ role: "installer", personId: w.installerA }))?.mime).toBe("image/webp");
      expect(await open({ role: "owner", personId: owner.id })).not.toBeNull();
      expect(await open({ role: "manager", personId: manager.id })).not.toBeNull();
      // Another installer, or the file asked for under another job, gets nothing.
      expect(await open({ role: "installer", personId: w.installerB })).toBeNull();
      expect(await open({ role: "owner", personId: owner.id }, w.jobB)).toBeNull();
      expect(
        await openJobPhoto(tx, photoStorage, { role: "owner", personId: owner.id }, w.jobA, "nope"),
      ).toBeNull();
    });
  });
});
