/**
 * Settings → Server with the database (B-44b, docs/BACKEND.md §19): the
 * newest numbers the server recorded, the last 24 hours in 15-minute steps
 * and the alerts of the last 30 days. Loaded on the server; null in the demo.
 */
export interface ServerHealthNow {
  /** 1-minute load average. */
  cpuLoad: number | null;
  cores: number | null;
  memoryUsedMiB: number | null;
  memoryTotalMiB: number | null;
  diskUsedMiB: number | null;
  diskTotalMiB: number | null;
  uptimeSeconds: number | null;
  dbSizeMiB: number | null;
  dbConnections: number | null;
  queue: number | null;
  walLagMinutes: number | null;
  backupAgeMinutes: number | null;
}

/** One 15-minute step of the last day, each value in percent of its maximum; null when unknown. */
export interface ServerHealthPoint {
  /** Start of the step, ISO. */
  at: string;
  cpu: number | null;
  memory: number | null;
  disk: number | null;
}

export type ServerAlertKind = "disk" | "memory" | "load";

export interface ServerHealthLive {
  /** When the newest row was recorded (ISO); null when the server has recorded none yet. */
  at: string | null;
  /** The newest row is older than 5 minutes: the worker is not recording. */
  stale: boolean;
  now: ServerHealthNow | null;
  /** The last 24 hours, oldest first. */
  day: readonly ServerHealthPoint[];
  /** Alerts sent in the last 30 days (one per problem, not per message). */
  incidents30d: number;
  lastIncident: { kind: ServerAlertKind; at: string } | null;
}
