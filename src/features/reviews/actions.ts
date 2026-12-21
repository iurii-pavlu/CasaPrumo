"use server";

/**
 * Server actions of the review request (B-26b, docs/BACKEND.md §4.4):
 * «Pedir avaliação» on the installer's paid screen and the owner's job card,
 * «Отзыв получен» with its stars, and the delay and Google link in Settings →
 * Компания. The services (B-26a) check the person again; these actions only
 * name the person from the session, check the input's shape and turn errors
 * into statuses the screens show. In the demo they answer "demo".
 * «Pedir avaliação» returns the wa.me link the server prepared, nothing else.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { appDb, dataSource } from "@/server/repositories";
import {
  markReviewReceived,
  openReviewRequest,
  ReviewError,
  saveReviewRules,
  type ReviewTarget,
} from "@/server/reviews/service";
import { REVIEW_DELAY_LIMITS, REVIEW_URL_MAX, isGoogleReviewUrl, type ReviewRules } from "./review-request";

type Common = { status: "demo" | "signed_out" | "forbidden" | "not_found" | "error" };

export type AskReviewResult =
  | { status: "ok"; waLink: string }
  | { status: "no_link" | "not_paid" | "already_received" | "cancelled" }
  | Common;

export type ReviewReceivedResult =
  { status: "ok"; rating: number } | { status: "not_sent" | "already_received" | "not_paid" } | Common;

export type ReviewRulesResult =
  | { status: "ok"; rules: ReviewRules }
  | { status: "invalid"; field: "delay" | "link" }
  | { status: "unchanged" }
  | Common;

type Viewer = NonNullable<Awaited<ReturnType<typeof authorize>>>;
async function viewerFor(
  gate: () => ReturnType<typeof authorize>,
): Promise<{ viewer: Viewer } | { status: "signed_out" | "forbidden" }> {
  try {
    const viewer = await gate();
    // Without the real sign-in nobody can be named in the journal, so nothing is saved.
    return viewer ? { viewer } : { status: "signed_out" };
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
}

const id = z.string().max(64);

async function ask(viewer: Viewer, target: ReviewTarget, channel?: "phone"): Promise<AskReviewResult> {
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer), channel);
    const opened = await withAudit(db, context, (tx, audit) =>
      openReviewRequest(tx, audit, viewer.personId, target),
    );
    return { status: "ok", waLink: opened.waLink };
  } catch (error) {
    if (error instanceof ReviewError) {
      const known = {
        NO_LINK: "no_link",
        NOT_PAID: "not_paid",
        ALREADY_RECEIVED: "already_received",
        CANCELLED: "cancelled",
        NOT_FOUND: "not_found",
        FORBIDDEN: "forbidden",
      } as const;
      if (error.code in known) return { status: known[error.code as keyof typeof known] };
    }
    console.error("[reviews] review request open failed:", errorLabel(error));
    return { status: "error" };
  }
}

/** «Pedir avaliação» on the installer's phone, for job `jobId`. */
export async function askReviewFromPhoneAction(jobId: string): Promise<AskReviewResult> {
  if (dataSource() !== "db") return { status: "demo" };
  const access = await viewerFor(async () => await authorize({ installerApp: true }));
  if (!("viewer" in access)) return access;
  const input = id.safeParse(jobId);
  if (!input.success) return { status: "error" };
  return ask(access.viewer, { jobId: input.data }, "phone");
}

/** «Попросить отзыв» on the owner's job card, for order `orderId`. */
export async function askReviewAction(orderId: string): Promise<AskReviewResult> {
  if (dataSource() !== "db") return { status: "demo" };
  const access = await viewerFor(async () => await authorize("jobs", "edit"));
  if (!("viewer" in access)) return access;
  const input = id.safeParse(orderId);
  if (!input.success) return { status: "error" };
  return ask(access.viewer, { orderId: input.data });
}

/** «Отзыв получен» with `rating` stars for order `orderId`. */
export async function reviewReceivedAction(orderId: string, rating: number): Promise<ReviewReceivedResult> {
  if (dataSource() !== "db") return { status: "demo" };
  const access = await viewerFor(async () => await authorize("jobs", "edit"));
  if (!("viewer" in access)) return access;
  const input = z.object({ orderId: id, rating: z.int().min(1).max(5) }).safeParse({ orderId, rating });
  if (!input.success) return { status: "error" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(access.viewer));
    const received = await withAudit(db, context, (tx, audit) =>
      markReviewReceived(tx, audit, access.viewer.personId, input.data.orderId, input.data.rating),
    );
    return { status: "ok", rating: received.rating };
  } catch (error) {
    if (error instanceof ReviewError) {
      if (error.code === "NOT_SENT") return { status: "not_sent" };
      if (error.code === "ALREADY_RECEIVED") return { status: "already_received" };
      if (error.code === "NOT_PAID") return { status: "not_paid" };
      if (error.code === "NOT_FOUND") return { status: "not_found" };
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
    }
    console.error("[reviews] review received failed:", errorLabel(error));
    return { status: "error" };
  }
}

/** Settings → Компания → «Просьба об отзыве»: the delay in minutes and the Google link, as typed. */
export async function saveReviewRulesAction(form: {
  delay: string;
  link: string;
}): Promise<ReviewRulesResult> {
  if (dataSource() !== "db") return { status: "demo" };
  const access = await viewerFor(async () => await authorize("settings", "edit"));
  if (!("viewer" in access)) return access;
  const input = z
    .object({ delay: z.string().max(10), link: z.string().max(REVIEW_URL_MAX + 50) })
    .strict()
    .safeParse(form);
  if (!input.success) return { status: "error" };
  const delay = /^\s*\d{1,4}\s*$/.test(input.data.delay) ? Number(input.data.delay) : Number.NaN;
  if (!(delay >= REVIEW_DELAY_LIMITS.min && delay <= REVIEW_DELAY_LIMITS.max))
    return { status: "invalid", field: "delay" };
  const link = input.data.link.trim();
  if (link !== "" && !isGoogleReviewUrl(link)) return { status: "invalid", field: "link" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(access.viewer));
    const rules = await withAudit(db, context, (tx, audit) =>
      saveReviewRules(tx, audit, access.viewer.personId, { delayMinutes: delay, googleReviewUrl: link }),
    );
    return { status: "ok", rules };
  } catch (error) {
    if (error instanceof ReviewError) {
      if (error.code === "UNCHANGED") return { status: "unchanged" };
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      if (error.code === "INVALID") return { status: "invalid", field: "link" };
    }
    console.error("[reviews] review rules save failed:", errorLabel(error));
    return { status: "error" };
  }
}
