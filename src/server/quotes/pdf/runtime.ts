import { authDeps } from "@/server/auth";
import { fileStorage } from "@/server/files";
import type { QuotePdfDeps } from "./service";
import { quoteLinkKey } from "./link";

/**
 * The PDF service's dependencies in the running app: the app's database pool
 * and settings of the real sign-in (B-08), the S3 storage from `.env`. Null
 * in the demo (no database, no secret) or while S3 is not set up.
 */
export async function quotePdfRuntime(): Promise<QuotePdfDeps | null> {
  const deps = await authDeps();
  const storage = fileStorage();
  if (!deps || !storage) return null;
  return { db: deps.db, storage, linkKey: quoteLinkKey(deps.env.secret), baseUrl: deps.env.baseUrl };
}
