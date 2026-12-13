/**
 * Rules of Settings → «ИИ и уведомления» (S-24, A-26), pure so that the Phase B
 * settings service reuses them (docs/BACKEND.md §16).
 *
 * Secrets are write-only (BACKEND §16.1, §16.2): a key or token typed in the
 * form goes into `saveConnection` / `saveBotToken` and comes out only as its
 * last four characters. No function here returns, stores or logs the secret.
 * Every write checks `canEditSettings` (owner only) itself, not only the UI.
 */
import { parseAmountInput } from "@/features/finance/logic";
import { formatMoney, formatMoneyWhole } from "@/lib/format";
import { canEditSettings } from "@/lib/permissions";
import type { Role } from "@/demo/types";
import {
  dailyTimes,
  weeklySlots,
  type AiConnection,
  type AiRoute,
  type AiUseCase,
  type ConnectionStatus,
  type ConnectionType,
  type Delivery,
  type NotificationEvent,
  type NotificationRule,
  type TelegramBot,
  type TelegramRecipient,
} from "@/demo/settings";

function assertOwner(role: Role, what: string): void {
  if (!canEditSettings(role)) throw new Error(`Role ${role} cannot change ${what}`);
}

/** "sk-…9b1d" → "9b1d". Only these four characters are ever kept. */
export function secretLast4(secret: string): string {
  return secret.trim().slice(-4);
}

/** "••••9b1d", or null when nothing is saved. */
export function maskedLast4(last4: string | null): string | null {
  return last4 ? `••••${last4}` : null;
}

/** R$ amount for an input field: 600 → "R$ 6", 650 → "R$ 6,50". */
export function moneyInputValue(cents: number): string {
  return cents % 100 === 0 ? formatMoneyWhole(cents) : formatMoney(cents);
}

// ── AI connections ────────────────────────────────────────────────────────

export interface ConnectionDraft {
  name: string;
  type: ConnectionType;
  baseUrl: string;
  model: string;
  /** Typed key; "" keeps the saved one. Lives only in the form until saved. */
  apiKey: string;
  dailyCap: string;
}

export type ConnectionError =
  | "nameRequired"
  | "nameTaken"
  | "urlInvalid"
  | "modelRequired"
  | "keyRequired"
  | "keyTooShort"
  | "capInvalid";

export type ConnectionErrors = Partial<Record<keyof ConnectionDraft, ConnectionError>>;

export function draftFrom(connection: AiConnection | null): ConnectionDraft {
  if (!connection) return { name: "", type: "openai_chat", baseUrl: "", model: "", apiKey: "", dailyCap: "" };
  return {
    name: connection.name,
    type: connection.type,
    baseUrl: connection.baseUrl,
    model: connection.model,
    apiKey: "",
    dailyCap: moneyInputValue(connection.dailyCapCents),
  };
}

/**
 * HTTPS endpoint, or plain HTTP to this machine for a local model
 * (Ollama, LM Studio; BACKEND §16.1).
 */
export function isEndpointUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === "https:") return url.hostname.length > 0;
  return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

export function validateConnection(
  draft: ConnectionDraft,
  connections: readonly AiConnection[],
  editingId: string | null,
): ConnectionErrors {
  const errors: ConnectionErrors = {};
  const name = draft.name.trim();
  if (!name) errors.name = "nameRequired";
  else if (connections.some((c) => c.id !== editingId && c.name.trim().toLowerCase() === name.toLowerCase()))
    errors.name = "nameTaken";
  if (!isEndpointUrl(draft.baseUrl)) errors.baseUrl = "urlInvalid";
  if (!draft.model.trim()) errors.model = "modelRequired";
  const saved = connections.find((c) => c.id === editingId);
  const key = draft.apiKey.trim();
  if (!key && !saved?.keyLast4) errors.apiKey = "keyRequired";
  else if (key && key.length < 8) errors.apiKey = "keyTooShort";
  if (parseAmountInput(draft.dailyCap) === null) errors.dailyCap = "capInvalid";
  return errors;
}

/** A field that changed on save, for the toast and the journal. The key shows only masked. */
export interface FieldChange {
  field: "name" | "type" | "baseUrl" | "model" | "key" | "dailyCap";
  from: string | null;
  to: string;
}

/**
 * Creates or updates a connection from a valid draft. The typed key is
 * reduced to its last four characters here and dropped. Changing the
 * endpoint, type, model or key makes the connection untested again.
 */
export function saveConnection(
  role: Role,
  connections: readonly AiConnection[],
  editingId: string | null,
  draft: ConnectionDraft,
  newId: string,
): { connections: AiConnection[]; saved: AiConnection; changes: FieldChange[] } {
  assertOwner(role, "AI connections");
  if (Object.keys(validateConnection(draft, connections, editingId)).length > 0)
    throw new Error("Connection draft is not valid");
  const before = connections.find((c) => c.id === editingId) ?? null;
  const key = draft.apiKey.trim();
  const keyLast4 = key ? secretLast4(key) : (before?.keyLast4 ?? null);
  const fields = {
    name: draft.name.trim(),
    type: draft.type,
    baseUrl: draft.baseUrl.trim().replace(/\/+$/, ""),
    model: draft.model.trim(),
    keyLast4,
    dailyCapCents: parseAmountInput(draft.dailyCap) ?? 0,
  };
  const changes: FieldChange[] = [];
  const track = (field: FieldChange["field"], from: string | null, to: string) => {
    if (from !== to) changes.push({ field, from, to });
  };
  track("name", before?.name ?? null, fields.name);
  track("type", before?.type ?? null, fields.type);
  track("baseUrl", before?.baseUrl ?? null, fields.baseUrl);
  track("model", before?.model ?? null, fields.model);
  if (key)
    changes.push({ field: "key", from: maskedLast4(before?.keyLast4 ?? null), to: maskedLast4(keyLast4)! });
  track("dailyCap", before ? formatMoney(before.dailyCapCents) : null, formatMoney(fields.dailyCapCents));

  const needsTest =
    !before ||
    key !== "" ||
    before.baseUrl !== fields.baseUrl ||
    before.type !== fields.type ||
    before.model !== fields.model;
  const saved: AiConnection = {
    id: before?.id ?? newId,
    ...fields,
    status: needsTest ? { kind: "untested" } : before.status,
  };
  const next = before ? connections.map((c) => (c.id === before.id ? saved : c)) : [...connections, saved];
  return { connections: next, saved, changes };
}

/** Typical answer time of a 1–5 token test request, by connection type (demo). */
const demoLatencyMs: Record<ConnectionType, number> = {
  openai_chat: 520,
  openai_responses: 640,
  anthropic_messages: 880,
};

/**
 * «Проверить подключение». The prototype sends nothing: it checks what can be
 * checked locally (endpoint, a key saved or typed) and returns a demo latency.
 * Phase B sends a minimal request through the gateway (BACKEND §16.1).
 */
export function testConnection(
  draft: Pick<ConnectionDraft, "type" | "baseUrl" | "apiKey">,
  saved: AiConnection | null,
  now: string,
): ConnectionStatus & { reason?: "urlInvalid" | "keyRequired" } {
  if (!isEndpointUrl(draft.baseUrl)) return { kind: "error", testedAt: now, reason: "urlInvalid" };
  if (!draft.apiKey.trim() && !saved?.keyLast4)
    return { kind: "error", testedAt: now, reason: "keyRequired" };
  const unchanged =
    saved?.status.kind === "ok" &&
    !draft.apiKey.trim() &&
    saved.baseUrl === draft.baseUrl.trim().replace(/\/+$/, "") &&
    saved.type === draft.type;
  const latencyMs =
    unchanged && saved.status.kind === "ok" ? saved.status.latencyMs : demoLatencyMs[draft.type];
  return { kind: "ok", latencyMs, testedAt: now };
}

/** Stores the result of a test on a saved connection (`last_test_at`, `last_latency_ms`). */
export function recordTest(
  role: Role,
  connections: readonly AiConnection[],
  id: string,
  status: ConnectionStatus,
): AiConnection[] {
  assertOwner(role, "AI connections");
  return connections.map((c) => (c.id === id ? { ...c, status } : c));
}

// ── Routing ───────────────────────────────────────────────────────────────

/** Sets which connection serves a use case; a fallback equal to the primary is dropped. */
export function setRoute(
  role: Role,
  routes: readonly AiRoute[],
  connections: readonly AiConnection[],
  useCase: AiUseCase,
  connectionId: string,
  fallbackId: string | null,
): AiRoute[] {
  assertOwner(role, "AI routing");
  const exists = (id: string) => connections.some((c) => c.id === id);
  if (!exists(connectionId)) throw new Error(`Unknown connection ${connectionId}`);
  if (fallbackId !== null && !exists(fallbackId)) throw new Error(`Unknown connection ${fallbackId}`);
  const fallback = fallbackId === connectionId ? null : fallbackId;
  return routes.map((r) => (r.useCase === useCase ? { ...r, connectionId, fallbackId: fallback } : r));
}

// ── Telegram ──────────────────────────────────────────────────────────────

/** A @BotFather token looks like "123456789:AA…" (digits, colon, 30+ letters). */
export function isBotToken(value: string): boolean {
  return /^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(value.trim());
}

/** Saves a new bot token; only its last four characters are kept. */
export function saveBotToken(role: Role, bot: TelegramBot, token: string): TelegramBot {
  assertOwner(role, "the Telegram bot");
  if (!isBotToken(token)) throw new Error("Not a bot token");
  return { ...bot, tokenLast4: secretLast4(token), status: "connected" };
}

/** One-time deep link a person (or the team group) opens to link Telegram (BACKEND §16.2). */
export function recipientLink(bot: TelegramBot, recipient: TelegramRecipient): string | null {
  if (!recipient.linkCode) return null;
  const param = recipient.kind === "group" ? "startgroup" : "start";
  return `https://t.me/${bot.username}?${param}=${recipient.linkCode}`;
}

/** «Подключить»: issues a link code and waits for the person or group to open it. */
export function requestLink(
  role: Role,
  recipients: readonly TelegramRecipient[],
  id: string,
  code: string,
): TelegramRecipient[] {
  assertOwner(role, "Telegram recipients");
  return recipients.map((r) =>
    r.id === id && r.status !== "linked" ? { ...r, status: "linkSent", linkCode: r.linkCode ?? code } : r,
  );
}

// ── Notification rules ────────────────────────────────────────────────────

export function isWeeklySlot(id: string | null): boolean {
  return weeklySlots.some((s) => s.id === id);
}

/** The time a delivery needs: none, a daily "HH:MM" or a weekly slot. */
function atFor(delivery: Delivery, current: string | null): string | null {
  if (delivery === "daily") return current && dailyTimes.includes(current) ? current : "09:00";
  if (delivery === "weekly") return isWeeklySlot(current) ? current : "mon0730";
  return null;
}

export function updateRule(
  role: Role,
  rules: readonly NotificationRule[],
  event: NotificationEvent,
  patch: Partial<Pick<NotificationRule, "enabled" | "delivery" | "at">>,
): NotificationRule[] {
  assertOwner(role, "notification rules");
  return rules.map((r) => {
    if (r.event !== event) return r;
    const delivery = patch.delivery ?? r.delivery;
    const at = atFor(delivery, patch.at !== undefined ? patch.at : r.at);
    return { ...r, enabled: patch.enabled ?? r.enabled, delivery, at };
  });
}

function minutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

/** Whether a local "HH:MM" falls in quiet hours; the range may cross midnight (21:00–07:00). */
export function inQuietHours(time: string, from: string, to: string): boolean {
  const t = minutes(time);
  const a = minutes(from);
  const b = minutes(to);
  return a <= b ? t >= a && t < b : t >= a || t < b;
}

/**
 * When a message at local `time` goes out: urgent events go at once; others
 * wait for the end of quiet hours (BACKEND §16.3). Returns null when it goes
 * at `time`, else the time it waits for.
 */
export function quietHoursDelay(
  time: string,
  urgent: boolean,
  quiet: { from: string; to: string },
): string | null {
  if (urgent || !inQuietHours(time, quiet.from, quiet.to)) return null;
  return quiet.to;
}
