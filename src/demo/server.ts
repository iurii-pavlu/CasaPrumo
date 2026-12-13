/**
 * Settings → «Сервер и обновления» (S-24, mockup Server, docs/BACKEND.md
 * §18–19). Invented demo values at the anchor Mon 07/12/2026 17:42: what the
 * updater agent and the health collector would report. No host is chosen,
 * so nothing here names a provider, an address or a credential.
 */
import { deepFreeze } from "./freeze";
import type { LocalizedText } from "./types";

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });

/** A GitHub Release of the panel (BACKEND §17). */
export interface Release {
  version: string;
  /** YYYY-MM-DD. */
  releasedOn: string;
  /** Owner-facing notes, from CHANGELOG.md. */
  notes: readonly LocalizedText[];
  /** Number of database migrations in the release. */
  migrations: number;
  /** The release asks for a server reboot after install. */
  requiresReboot: boolean;
}

/** Every release the demo knows, oldest first. */
export const releases: readonly Release[] = deepFreeze([
  { version: "v0.3.0", releasedOn: "2026-11-14", notes: [], migrations: 4, requiresReboot: false },
  { version: "v0.3.1", releasedOn: "2026-11-21", notes: [], migrations: 1, requiresReboot: false },
  { version: "v0.3.2", releasedOn: "2026-11-28", notes: [], migrations: 3, requiresReboot: false },
  {
    version: "v0.4.0",
    releasedOn: "2026-12-06",
    notes: [
      t(
        "Калькулятор сметы с предупреждением о низком чеке",
        "Calculadora de orçamento com aviso de ticket baixo",
      ),
      t("Просьба об отзыве после оплаты Pix", "Pedido de avaliação após o pagamento Pix"),
      t(
        "Исправлено: повторный вебхук банка больше не создаёт второй платёж",
        "Corrigido: um webhook repetido do banco não cria mais um segundo pagamento",
      ),
    ],
    migrations: 2,
    requiresReboot: false,
  },
]);

/** The install steps of BACKEND §18, in order. */
export const updateSteps = ["backup", "pull", "migrate", "restart", "health"] as const;
export type UpdateStep = (typeof updateSteps)[number];

/** Typical duration of each step in seconds (the health check watches for 5 minutes). */
export const stepSeconds: Readonly<Record<UpdateStep, number>> = deepFreeze({
  backup: 60,
  pull: 40,
  migrate: 20,
  restart: 30,
  health: 300,
});

export type StepStatus = "pending" | "running" | "done" | "failed";

export interface StepRun {
  step: UpdateStep;
  status: StepStatus;
  /** Seconds the step took, once finished. */
  seconds?: number;
}

/** One install run as the updater agent logs it. */
export interface UpdateRun {
  /** Version being installed. */
  version: string;
  /** Version that was running before. */
  fromVersion: string;
  startedAt: string;
  migrations: number;
  steps: readonly StepRun[];
  /** `rolledBack`: the health check failed and the previous version came back by itself. */
  outcome: "running" | "ok" | "rolledBack";
}

export type HistoryKind = "install" | "rollback" | "reboot";
/** `rolledBackThenOk`: an automatic rollback, then a successful retry (seed only). */
export type HistoryResult = "ok" | "rolledBack" | "rolledBackThenOk";

/** A row of «История обновлений» (BACKEND §18.4). */
export interface HistoryEntry {
  id: string;
  kind: HistoryKind;
  /** Install: the new version; rollback: the version returned to; reboot: the running version. */
  version: string;
  at: string;
  /** Person id (`people` in company.ts). */
  by: string;
  minutes: number;
  result: HistoryResult;
}

export interface ServerHealth {
  cpuLoad: number;
  cores: number;
  memoryUsedMiB: number;
  memoryTotalMiB: number;
  diskUsedGb: number;
  diskTotalGb: number;
  /** 95th percentile response time. */
  p95Ms: number;
  /** Share of failed requests, in hundredths of a percent (0 = 0,00%). */
  errorRateBp: number;
}

export type ServiceId = "web" | "worker" | "db" | "proxy" | "updater";

export interface ServiceStatus {
  id: ServiceId;
  state: "running" | "restarting" | "stopped";
  restarts: number;
}

export interface ServerState {
  installed: string;
  /** Version kept as the `previous` image for «Вернуть прошлую версию»; null when there is none. */
  previous: string | null;
  /** Newer release found by the last check; null when up to date. */
  available: string | null;
  lastCheckAt: string;
  lastRun: UpdateRun;
  history: readonly HistoryEntry[];
  reboot: { required: boolean; scheduledFor: string | null };
  /** When the server last started. */
  upSince: string;
  incidents30d: number;
  health: ServerHealth;
  services: readonly ServiceStatus[];
  queue: number;
  dbSizeMiB: number;
  /** YYYY-MM-DD. */
  certificateUntil: string;
}

/** Night slot suggested for a reboot (BACKEND §18.3). */
export const nightRebootAt = "04:15";
/** Expected downtime of a reboot, minutes. */
export const rebootDowntimeMinutes = 2;

/** Typical time to switch back to the image kept as `previous`, in minutes. */
export const rollbackMinutes = 2;

/** Alert thresholds of BACKEND §19 (rules live in §16.3). */
export const healthAlerts = deepFreeze({
  diskFreeMinPercent: 15,
  memoryMaxPercent: 90,
  cpuLoadMaxPerCore: 1.5,
});

export const serverState: ServerState = deepFreeze({
  installed: "v0.3.2",
  previous: "v0.3.1",
  available: "v0.4.0",
  lastCheckAt: "2026-12-07T04:30:00-03:00",
  lastRun: {
    version: "v0.3.2",
    fromVersion: "v0.3.1",
    startedAt: "2026-11-28T02:10:00-03:00",
    migrations: 3,
    steps: [
      { step: "backup", status: "done", seconds: 60 },
      { step: "pull", status: "done", seconds: 40 },
      { step: "migrate", status: "done", seconds: 20 },
      { step: "restart", status: "done", seconds: 30 },
      { step: "health", status: "done", seconds: 300 },
    ],
    outcome: "ok",
  },
  history: [
    {
      id: "upd-032",
      kind: "install",
      version: "v0.3.2",
      at: "2026-11-28T02:10:00-03:00",
      by: "owner",
      minutes: 8,
      result: "ok",
    },
    {
      id: "upd-031",
      kind: "install",
      version: "v0.3.1",
      at: "2026-11-21T01:40:00-03:00",
      by: "owner",
      minutes: 6,
      result: "rolledBackThenOk",
    },
    {
      id: "upd-030",
      kind: "install",
      version: "v0.3.0",
      at: "2026-11-14T23:05:00-03:00",
      by: "owner",
      minutes: 9,
      result: "ok",
    },
  ],
  reboot: { required: true, scheduledFor: null },
  upSince: "2026-11-25T09:15:00-03:00",
  incidents30d: 0,
  health: {
    cpuLoad: 0.42,
    cores: 4,
    memoryUsedMiB: 3174,
    memoryTotalMiB: 8192,
    diskUsedGb: 19,
    diskTotalGb: 80,
    p95Ms: 180,
    errorRateBp: 0,
  },
  services: [
    { id: "web", state: "running", restarts: 0 },
    { id: "worker", state: "running", restarts: 0 },
    { id: "db", state: "running", restarts: 0 },
    { id: "proxy", state: "running", restarts: 0 },
    { id: "updater", state: "running", restarts: 0 },
  ],
  queue: 0,
  dbSizeMiB: 1229,
  certificateUntil: "2027-03-03",
});
