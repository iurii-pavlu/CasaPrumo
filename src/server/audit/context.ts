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
 * Client address behind the reverse proxy. Caddy (B-38) replaces any
 * X-Forwarded-For sent by the client with the real one, so the LAST address
 * is the one our own proxy saw; earlier ones are whatever the client claimed.
 */
function clientIp(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const last = forwarded.split(",").at(-1);
    const ip = cleanIp(last);
    if (ip) return ip;
  }
  return cleanIp(headers.get("x-real-ip"));
}

/**
 * Context for entries written while serving a request (route handler or
 * server action): who, from which address and browser, and one request id
 * shared by the entries and the app logs (§8.2).
 */
export function auditContextFromRequest(
  headers: Headers,
  actor: AuditActor,
  channel: Extract<AuditChannel, "web" | "phone" | "api" | "agent"> = "web",
): AuditContext {
  const requestId = headers.get("x-request-id");
  return {
    ...actor,
    actorRole: actor.actorRole ?? null,
    channel,
    requestId: requestId && /^[A-Za-z0-9._:-]{1,128}$/.test(requestId) ? requestId : randomUUID(),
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
