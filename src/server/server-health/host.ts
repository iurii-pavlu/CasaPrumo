/**
 * The host's own numbers (docs/BACKEND.md §19, B-44a), read by the worker from
 * inside its container: Linux shows the host's `/proc/loadavg`, `/proc/meminfo`
 * and `/proc/uptime` to every container, and the container's root file system
 * is on the disk Docker keeps everything on, so `statfs("/")` gives that disk.
 * The parsers are pure (unit-tested); `readHost` reads the files and never
 * throws: a value it cannot read is null.
 */
import { readFile, statfs } from "node:fs/promises";
import { availableParallelism } from "node:os";

export interface HostReading {
  load1X100: number | null;
  load5X100: number | null;
  load15X100: number | null;
  cores: number | null;
  memUsedMib: number | null;
  memTotalMib: number | null;
  swapUsedMib: number | null;
  swapTotalMib: number | null;
  diskUsedMib: number | null;
  diskTotalMib: number | null;
  uptimeSeconds: number | null;
}

/** "0.42 0.38 0.30 1/234 5678" → the three load averages ×100. */
export function parseLoadavg(text: string): Pick<HostReading, "load1X100" | "load5X100" | "load15X100"> {
  const [a, b, c] = text
    .trim()
    .split(/\s+/)
    .map((token) => (/^\d+(\.\d+)?$/.test(token) ? Number(token) : undefined));
  const x100 = (n: number | undefined) =>
    n !== undefined && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
  return { load1X100: x100(a), load5X100: x100(b), load15X100: x100(c) };
}

/**
 * `/proc/meminfo` (kB) → MiB. Used memory is what the programs hold: total
 * minus "available" (which counts the page cache the kernel gives back).
 */
export function parseMeminfo(
  text: string,
): Pick<HostReading, "memUsedMib" | "memTotalMib" | "swapUsedMib" | "swapTotalMib"> {
  const kb = new Map<string, number>();
  for (const line of text.split("\n")) {
    const m = /^(\w+):\s+(\d+)\s*kB/.exec(line);
    if (m) kb.set(m[1], Number(m[2]));
  }
  const mib = (n: number | undefined) => (n === undefined ? null : Math.round(n / 1024));
  const total = kb.get("MemTotal");
  const available = kb.get("MemAvailable");
  const swapTotal = kb.get("SwapTotal");
  const swapFree = kb.get("SwapFree");
  return {
    memTotalMib: mib(total),
    memUsedMib: total !== undefined && available !== undefined ? mib(total - available) : null,
    swapTotalMib: mib(swapTotal),
    swapUsedMib: swapTotal !== undefined && swapFree !== undefined ? mib(swapTotal - swapFree) : null,
  };
}

/** "12345.67 45678.90" → 12345 whole seconds since the host started. */
export function parseUptime(text: string): number | null {
  const n = Number(text.trim().split(/\s+/)[0]);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/** A file system's size and use in MiB, as `df` counts it (blocks for ordinary users). */
export function diskOf(fs: { bsize: number; blocks: number; bfree: number; bavail: number }): {
  diskUsedMib: number;
  diskTotalMib: number;
} {
  const mib = (blocks: number) => Math.round((blocks * fs.bsize) / 1_048_576);
  const used = fs.blocks - fs.bfree;
  // What `df` calls the size: used plus what an ordinary user may still write.
  return { diskUsedMib: mib(used), diskTotalMib: mib(used + fs.bavail) };
}

const read = (path: string) => readFile(path, "utf8").catch(() => null);

/** Reads the host now; a value that cannot be read is null. */
export async function readHost(root = "/"): Promise<HostReading> {
  const [loadavg, meminfo, uptime] = await Promise.all([
    read("/proc/loadavg"),
    read("/proc/meminfo"),
    read("/proc/uptime"),
  ]);
  const disk = await statfs(root)
    .then(diskOf)
    .catch(() => ({ diskUsedMib: null, diskTotalMib: null }));
  const empty = { load1X100: null, load5X100: null, load15X100: null };
  const noMemory = { memUsedMib: null, memTotalMib: null, swapUsedMib: null, swapTotalMib: null };
  return {
    ...(loadavg ? parseLoadavg(loadavg) : empty),
    ...(meminfo ? parseMeminfo(meminfo) : noMemory),
    ...disk,
    cores: availableParallelism(),
    uptimeSeconds: uptime ? parseUptime(uptime) : null,
  };
}
