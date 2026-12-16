"use server";

/**
 * Server actions of Settings → «Пользователи и права» (B-12). Only the owner
 * reaches them (Settings is the owner's, ADR 0010) and the users service
 * checks the owner role again. With the real sign-in each change and its
 * journal entry are one transaction; in the demo they answer "demo" and the
 * screen keeps the Phase A behaviour on the device. What comes back: a
 * status, the owner's list of people and, for an invitation, its link once.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor, type SignedInViewer } from "@/server/access";
import { auditContextFromRequest } from "@/server/audit";
import { authDeps, errorLabel, type AuthDeps } from "@/server/auth";
import {
  deactivateUser,
  inviteUser,
  listUsers,
  reactivateUser,
  renewInvitation,
  UsersError,
  type UserRow,
} from "@/server/users";
import { parseInvite, type InviteDraft, type InviteErrors } from "./users-logic";

type Refusal = { status: "demo" | "signed_out" | "forbidden" | "not_allowed" | "error" };

export type InviteActionResult =
  | { status: "ok"; users: UserRow[]; link: string; email: string }
  | { status: "invalid"; errors: InviteErrors }
  | Refusal;
export type RenewInviteActionResult = { status: "ok"; users: UserRow[]; link: string } | Refusal;
export type DeactivateActionResult = { status: "ok"; users: UserRow[]; endedSessions: number } | Refusal;
export type ReactivateActionResult =
  { status: "ok"; users: UserRow[]; state: "active" | "invited" } | Refusal;

interface Owner {
  deps: AuthDeps;
  viewer: SignedInViewer;
}

/** The signed-in owner and the sign-in's dependencies, or why not. */
async function owner(): Promise<Owner | Refusal> {
  let viewer: SignedInViewer | null;
  try {
    viewer = await authorize("settings", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  const deps = await authDeps();
  if (!deps || !viewer) return { status: "demo" };
  if (viewer.role !== "owner") return { status: "forbidden" };
  return { deps, viewer };
}

async function run<T>(
  what: string,
  work: (o: Owner, context: ReturnType<typeof auditContextFromRequest>) => Promise<T>,
): Promise<T | Refusal> {
  const o = await owner();
  if ("status" in o) return o;
  try {
    return await work(o, auditContextFromRequest(await headers(), routeActor(o.viewer)));
  } catch (error) {
    if (error instanceof UsersError) {
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      if (error.code === "NOT_FOUND" || error.code === "NOT_ALLOWED") return { status: "not_allowed" };
    }
    console.error(`[users] ${what} failed:`, errorLabel(error));
    return { status: "error" };
  }
}

const actor = (o: Owner) => ({ id: o.viewer.personId, role: o.viewer.role });
const userId = z.uuid();

// What the form sends: strings only, a bounded size, nothing else.
const inviteInput = z
  .object({
    name: z.string().max(200),
    email: z.string().max(300),
    role: z.string().max(20),
    position: z.string().max(200),
    locale: z.string().max(10),
    work: z.array(z.string().max(20)).max(4),
  })
  .strict();

export async function inviteUserAction(draft: InviteDraft): Promise<InviteActionResult> {
  return run("invitation", async (o, context) => {
    const input = inviteInput.safeParse(draft);
    if (!input.success) return { status: "error" } as const;
    const parsed = parseInvite(input.data as InviteDraft);
    if (!parsed.ok) return { status: "invalid", errors: parsed.errors } as const;
    try {
      const { link } = await inviteUser(o.deps.db, context, actor(o), parsed.value, o.deps.env.baseUrl);
      return {
        status: "ok",
        users: await listUsers(o.deps.db, actor(o)),
        link,
        email: parsed.value.email,
      } as const;
    } catch (error) {
      if (error instanceof UsersError && error.code === "EMAIL_TAKEN")
        return { status: "invalid", errors: { email: "emailTaken" } } as const;
      throw error;
    }
  });
}

export async function renewInviteAction(id: string): Promise<RenewInviteActionResult> {
  return run("new invitation link", async (o, context) => {
    if (!userId.safeParse(id).success) return { status: "not_allowed" } as const;
    const { link } = await renewInvitation(o.deps.db, context, actor(o), id, o.deps.env.baseUrl);
    return { status: "ok", users: await listUsers(o.deps.db, actor(o)), link } as const;
  });
}

export async function deactivateUserAction(id: string): Promise<DeactivateActionResult> {
  return run("deactivation", async (o, context) => {
    if (!userId.safeParse(id).success) return { status: "not_allowed" } as const;
    const { endedSessions } = await deactivateUser(o.deps.db, context, actor(o), id);
    return { status: "ok", users: await listUsers(o.deps.db, actor(o)), endedSessions } as const;
  });
}

export async function reactivateUserAction(id: string): Promise<ReactivateActionResult> {
  return run("reactivation", async (o, context) => {
    if (!userId.safeParse(id).success) return { status: "not_allowed" } as const;
    const { status } = await reactivateUser(o.deps.db, context, actor(o), id);
    return { status: "ok", users: await listUsers(o.deps.db, actor(o)), state: status } as const;
  });
}
