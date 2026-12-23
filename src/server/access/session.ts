/**
 * Who is asking, read once per request (B-10). The role and the person come
 * from the session row and `users` (getCurrentSession, B-08), never from the
 * browser; the demo role picker is not consulted outside the demo.
 */
import { cache } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";
import { eq } from "drizzle-orm";
import { users } from "@/db/schema";
import type { ContractorWork } from "@/demo/types";
import type { Viewer } from "@/lib/viewer";
import type { DbExecutor } from "../audit/types";
import { authDeps, errorLabel, getCurrentSession } from "../auth";
import { editsOf, loadPermissionMatrix, matrixFromRows, pagesOf, type PermissionMatrix } from "./matrix";

/** The signed-in person as screens see them. */
export interface SignedInViewer extends Viewer {
  name: string;
}

export type RequestAccess =
  { mode: "demo" } | { mode: "real"; viewer: SignedInViewer | null; matrix: PermissionMatrix };

const noRows = matrixFromRows([]);

/** What a contractor does (B-11, `users.contractor_work`): Social opens to a content contractor. */
async function contractorWorkOf(db: DbExecutor, userId: string): Promise<ContractorWork[]> {
  const [row] = await db.select({ work: users.contractorWork }).from(users).where(eq(users.id, userId));
  return row?.work ?? [];
}

/**
 * The demo, or the real sign-in with the person (null when signed out) and
 * the matrix. Deduplicated per request by React's `cache`, so a layout and
 * its page read the session once. A failed session lookup counts as signed
 * out (docs/adr/0008-auth.md); a failed matrix read is an error, never "allowed".
 */
export const requestAccess = cache(async (): Promise<RequestAccess> => {
  await connection();
  const deps = await authDeps();
  if (!deps) return { mode: "demo" };
  let session: Awaited<ReturnType<typeof getCurrentSession>> = null;
  try {
    session = await getCurrentSession(deps, await headers());
  } catch (error) {
    console.error("[access] session check failed:", errorLabel(error));
  }
  if (!session) return { mode: "real", viewer: null, matrix: noRows };
  const [matrix, work] = await Promise.all([
    loadPermissionMatrix(deps.db),
    session.role === "contractor" ? contractorWorkOf(deps.db, session.userId) : Promise.resolve([]),
  ]);
  const pages = pagesOf(matrix, session.role, work);
  return {
    mode: "real",
    viewer: {
      role: session.role,
      personId: session.userId,
      work,
      name: session.name,
      pages,
      edits: editsOf(matrix, session.role, pages),
    },
    matrix,
  };
});
