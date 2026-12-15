import { randomUUID } from "node:crypto";
import { cleanIp } from "./journal";
import type { AuditActorType, AuditChannel, AuditContext, AuditRole } from "./types";

/** The person or agent behind a request; the signed-in user from B-08 on. */
export interface AuditActor {
  actorType: Extract<AuditActorType, "user" | "agent">;
  /** The person's or agent's uuid; null when unknown (a refused sign-in). */
  actorId: string | null;
  actorRole?: AuditRole | null;
}

/**
 * Client address behind the reverse proxy: the LAST X-Forwarded-For entry,
 * the one our own proxy (Caddy, B-38) appended; earlier ones are whatever the
 * client claimed. No other header is trusted (a client can send X-Real-IP).
 */
function clientIp(headers: Headers): string | null {
  return cleanIp(headers.get("x-forwarded-for")?.split(",").at(-1));
}

/**
 * Context for entries written while serving a request (route handler or
 * server action): who, from which address and browser, and one request id
 * shared by the entries and the app logs (§8.2). The id is made here, never
 * taken from the client's X-Request-Id, so no client can tie its entries to
 * another request.
 */
export function auditContextFromRequest(
  headers: Headers,
  actor: AuditActor,
  channel: Extract<AuditChannel, "web" | "phone" | "api" | "agent"> = "web",
): AuditContext {
  return {
    ...actor,
    actorRole: actor.actorRole ?? null,
    channel,
    requestId: randomUUID(),
    ip: clientIp(headers),
    userAgent: headers.get("user-agent"),
  };
}

/** Context for background jobs, webhooks and the system itself (no person, no browser). */
export function systemContext(
  actorType: Extract<AuditActorType, "system" | "job" | "webhook">,
): AuditContext {
  const channel: AuditChannel = actorType === "webhook" ? "webhook" : "schedule";
  return { actorType, actorId: null, actorRole: null, channel, requestId: randomUUID() };
}
