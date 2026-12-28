/** The chat models of `ai_connections` and which of them serves a use (H-02, docs/BACKEND.md §16.1). */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { aiConnections, aiRoutes } from "@/db/schema";
import type { AiUseCase } from "@/demo/settings";
import { API_KEY_PURPOSE } from "@/server/ai-engines/connections";
import { AiEngineError } from "@/server/ai-engines/errors";
import type { DbExecutor } from "@/server/audit/types";
import { decryptSecret, readMasterKey } from "@/server/secrets";
import { chatAdapters } from "./ask";
import type { ChatAccess, ChatAdapter, ChatApiType, ChatProvider } from "./types";

type Env = Record<string, string | undefined>;
type Row = typeof aiConnections.$inferSelect;

export interface ChatConnection {
  id: string;
  name: string;
  model: string;
  adapter: ChatAdapter;
  /** Decrypts the key, only when a call is made; an `AiEngineError` when it cannot. */
  open(): ChatAccess;
}

function connectionOf(row: Row, env: Env): ChatConnection {
  const { id, name, model, keyEnc } = row;
  const adapter = chatAdapters[row.type as ChatApiType];
  return {
    id,
    name,
    model,
    adapter,
    open() {
      let apiKey: string;
      try {
        apiKey = decryptSecret(keyEnc!, API_KEY_PURPOSE, readMasterKey(env));
      } catch {
        throw new AiEngineError("KEY_UNREADABLE", "The saved key cannot be decrypted", 0);
      }
      return {
        connectionId: id,
        provider: row.provider as ChatProvider | null,
        model,
        apiKey,
        inputCentsPerMtok: row.inputCentsPerMtok,
        cachedInputCentsPerMtok: row.cachedInputCentsPerMtok,
        outputCentsPerMtok: row.outputCentsPerMtok,
      };
    },
  };
}

/** A row that can chat: not one of the weekly check, with a key and a type that has an adapter. */
const canChat = (row: Row) => row.engine === null && row.keyEnc !== null && row.type in chatAdapters;

/** The connections that serve a use, the main one first; those that are off or hold no key are left out. */
export async function routeOf(tx: DbExecutor, useCase: AiUseCase, env: Env): Promise<ChatConnection[]> {
  const [route] = await tx.select().from(aiRoutes).where(eq(aiRoutes.useCase, useCase));
  if (!route) return [];
  const ids = [route.connectionId, route.fallbackConnectionId].filter((id) => id !== null);
  const rows = await tx
    .select()
    .from(aiConnections)
    .where(and(inArray(aiConnections.id, ids), eq(aiConnections.enabled, true)));
  return ids.flatMap((id) => {
    const row = rows.find((r) => r.id === id);
    return row && canChat(row) ? [connectionOf(row, env)] : [];
  });
}

/** One chat connection for its test, switched on or not; null when there is none to test. */
export async function chatConnection(tx: DbExecutor, id: string, env: Env): Promise<ChatConnection | null> {
  const [row] = await tx
    .select()
    .from(aiConnections)
    .where(and(eq(aiConnections.id, id), isNull(aiConnections.engine)));
  return row && canChat(row) ? connectionOf(row, env) : null;
}
