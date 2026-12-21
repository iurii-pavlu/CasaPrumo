import { describe, expect, it } from "vitest";
import { diskOf, parseLoadavg, parseMeminfo, parseUptime, readHost } from "./host";

describe("host readings (B-44a)", () => {
  it("parses the load averages ×100", () => {
    expect(parseLoadavg("0.42 0.38 1.05 1/234 5678\n")).toEqual({
      load1X100: 42,
      load5X100: 38,
      load15X100: 105,
    });
    expect(parseLoadavg("")).toEqual({ load1X100: null, load5X100: null, load15X100: null });
  });

  it("counts used memory as total minus available, in MiB", () => {
    const meminfo = [
      "MemTotal:        8388608 kB",
      "MemFree:          524288 kB",
      "MemAvailable:    5138022 kB",
      "Cached:          4194304 kB",
      "SwapTotal:       2097152 kB",
      "SwapFree:        1572864 kB",
    ].join("\n");
    expect(parseMeminfo(meminfo)).toEqual({
      memTotalMib: 8192,
      memUsedMib: 3174,
      swapTotalMib: 2048,
      swapUsedMib: 512,
    });
    expect(parseMeminfo("nothing")).toEqual({
      memTotalMib: null,
      memUsedMib: null,
      swapTotalMib: null,
      swapUsedMib: null,
    });
  });

  it("reads the uptime in whole seconds", () => {
    expect(parseUptime("12345.67 45678.90")).toBe(12345);
    expect(parseUptime("x")).toBeNull();
  });

  it("sizes the disk as df does: used plus what a user may still write", () => {
    // 4 KiB blocks: 20 GiB disk, 1 GiB reserved for root, 5 GiB used.
    const gib = 262_144;
    expect(diskOf({ bsize: 4096, blocks: 20 * gib, bfree: 15 * gib, bavail: 14 * gib })).toEqual({
      diskUsedMib: 5 * 1024,
      diskTotalMib: 19 * 1024,
    });
  });

  it("never throws and reads this machine", async () => {
    const host = await readHost();
    expect(host.cores).toBeGreaterThan(0);
    expect(host.diskTotalMib === null || host.diskTotalMib > 0).toBe(true);
  });
});
