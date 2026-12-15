import { connection } from "next/server";
import { authMode, type AuthMode } from "@/server/auth/config";

/**
 * Reads the sign-in mode per request, not at build time (B-08): the same
 * build runs the demo or the real sign-in depending on the server's .env.
 * Render it inside <Suspense> (cacheComponents).
 */
export async function WithAuthMode({ children }: { children: (mode: AuthMode) => React.ReactNode }) {
  await connection();
  return children(authMode());
}
