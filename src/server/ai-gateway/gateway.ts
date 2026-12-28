/**
 * The one way to a chat model (H-02, docs/BACKEND.md §11, §16.1, ADR 0017).
 *
 * - **Which model:** the route of the use; its fallback steps in when the main one fails or has
 *   reached its cap. A model that declines, or runs out of room, has answered: nobody else is asked.
 * - **The cap** is the connection's, per São Paulo day. A call that could pass it is not sent.
 * - **What is kept:** counts and the price, per person and day, and one journal entry per call. The
 *   question, the answer, the key and a provider's error texts are neither stored nor logged here.
 * - **Tools** are not run here: the caller checks a call's input, runs it with the person's own rights
 *   and asks again with the results.
 *
 * Never call it inside an open transaction: an answer can take minutes.
 */
import { eq } from "drizzle-orm";
import { aiConnections } from "@/db/schema";
import type { AiUseCase } from "@/demo/settings";
import { AiEngineError, type AiEngineErrorCode } from "@/server/ai-engines/errors";
import { httpsPost, type AiRequest, type AiTransport } from "@/server/ai-engines/transport";
import { recordAuditEvent, type AuditContext, type DbExecutor } from "@/server/audit";
import { cutText } from "@/server/audit/mask";
import { ceilingUsdMicros, sendChat } from "./ask";
import { inSystem, reserveSpend, settleSpend } from "./budget";
import { chatConnection, routeOf, type ChatConnection } from "./connections";
import { mayStandIn, standInReply } from "./stand-in";
import type { ChatAccess, ChatReply, ChatRequest } from "./types";

export type ChatFailure = AiEngineErrorCode | "CAP_REACHED";

/** No answer. The code and the reasons are ours, safe to show and to log. */
export class AiGatewayError extends Error {
  readonly code: "NOT_CONNECTED" | ChatFailure;
  /** What happened to each connection asked, the main one first. */
  readonly tried: { connection: string; failure: ChatFailure }[];
  constructor(code: AiGatewayError["code"], tried: AiGatewayError["tried"] = []) {
    super(`No AI answer: ${code}`);
    this.name = "AiGatewayError";
    this.code = code;
    this.tried = tried;
  }
}

export interface GatewayOptions {
  signal?: AbortSignal;
  now?: () => Date;
  transport?: AiTransport;
  env?: Record<string, string | undefined>;
}

/** The model has spoken; another one is not asked for a more pleasing answer. */
const FINAL: ReadonlySet<ChatFailure> = new Set(["DECLINED", "INCOMPLETE"]);

/**
 * One turn of a conversation. `context` says who asks: a person's calls are counted as theirs, any
 * other as the server's. The caller has already checked that the person may use the chat.
 */
export async function askChat(
  db: DbExecutor,
  context: AuditContext,
  useCase: AiUseCase,
  chat: ChatRequest,
  options: GatewayOptions = {},
): Promise<ChatReply> {
  const env = options.env ?? process.env;
  const connections = await inSystem(db, (tx) => routeOf(tx, useCase, env));
  if (connections.length === 0) {
    if (mayStandIn(env)) return standInReply(chat);
    throw new AiGatewayError("NOT_CONNECTED");
  }
  const tried: AiGatewayError["tried"] = [];
  for (const connection of connections) {
    const outcome = await callOnce(db, context, connection, chat, options);
    if ("reply" in outcome) return outcome.reply;
    tried.push({ connection: connection.name, failure: outcome.failure });
    if (FINAL.has(outcome.failure) || options.signal?.aborted) break;
  }
  throw new AiGatewayError(tried.at(-1)!.failure, tried);
}

type Outcome = { reply: ChatReply } | { failure: ChatFailure };

async function callOnce(
  db: DbExecutor,
  context: AuditContext,
  connection: ChatConnection,
  chat: ChatRequest,
  { signal, now = () => new Date(), transport = httpsPost }: GatewayOptions,
): Promise<Outcome> {
  const { adapter } = connection;
  // The results of a tool go on with a question that was counted when it was asked.
  const question = chat.messages.at(-1)?.role === "user";
  const userId = context.actorType === "user" ? (context.actorId ?? null) : null;
  let access: ChatAccess;
  let request: AiRequest;
  try {
    access = connection.open();
    request = adapter.build(access, chat);
  } catch (error) {
    // Nothing was sent: a key that does not decrypt or would not go into a header.
    if (!(error instanceof AiEngineError)) throw error;
    const failure = error.code;
    await inSystem(db, (tx) => journal(tx, context, connection, { failure, cost: 0 }));
    return { failure };
  }
  const reserved = await reserveSpend(
    db,
    {
      connectionId: connection.id,
      model: connection.model,
      userId,
      amount: ceilingUsdMicros(access, request, chat.maxOutputTokens),
    },
    now(),
  );
  if (!reserved) return { failure: "CAP_REACHED" };

  let reply: ChatReply;
  try {
    reply = await sendChat(adapter, access, request, transport, signal);
  } catch (error) {
    // Not the provider's doing: the reserved sum stays counted.
    if (!(error instanceof AiEngineError)) throw error;
    const { code: failure, costUsdMicros: cost } = error;
    await inSystem(db, async (tx) => {
      await settleSpend(tx, reserved, { cost, question });
      await journal(tx, context, connection, { failure, cost });
    });
    return { failure };
  }
  await inSystem(db, async (tx) => {
    await settleSpend(tx, reserved, { cost: reply.costUsdMicros, usage: reply.usage, question });
    await journal(tx, context, connection, { reply });
  });
  return { reply };
}

const dollars = (micros: number) => `US$ ${(micros / 1_000_000).toFixed(4).replace(".", ",")}`;

/** One entry per call, without a word of the question or the answer. */
async function journal(
  tx: DbExecutor,
  context: AuditContext,
  connection: ChatConnection,
  result: { reply: ChatReply } | { failure: ChatFailure; cost: number | null },
): Promise<void> {
  const entry = {
    section: "reports" as const,
    action: "ai_answer",
    entityType: "ai_connection",
    entityId: connection.id,
  };
  if ("failure" in result) {
    const { failure, cost } = result;
    await recordAuditEvent(tx, context, {
      ...entry,
      summaryRu: `ИИ не ответил (${connection.name}), расход ${cost === null ? "неизвестен" : dollars(cost)}`,
      diff: { after: { model: connection.model, costUsdMicros: cost } },
      result: "error",
      errorCode: failure,
    });
    return;
  }
  const { usage, costUsdMicros, model, toolCalls } = result.reply;
  const tokens = usage.inputTokens + usage.cachedInputTokens + usage.outputTokens;
  await recordAuditEvent(tx, context, {
    ...entry,
    summaryRu: `Ответ ИИ (${connection.name}): токенов ${tokens}, расход ${dollars(costUsdMicros)}`,
    diff: {
      after: { model: cutText(model, 100), ...usage, costUsdMicros, tools: toolCalls.length },
    },
  });
}

/** Any answer proves the key, the model and the address; thinking models rarely finish in so few tokens. */
const TEST: ChatRequest = {
  system: "Reply with the word ok.",
  messages: [{ role: "user", text: "ok?" }],
  tools: [],
  maxOutputTokens: 16,
};

export interface TestResult {
  failure: ChatFailure | null;
  latencyMs: number;
}

/**
 * Asks a connection for one word and keeps the result with it; the call is paid for and counted like
 * any other. Null when there is no such chat connection or it holds no key. The caller has checked that
 * the person is the owner.
 */
export async function testChatConnection(
  db: DbExecutor,
  context: AuditContext,
  connectionId: string,
  options: GatewayOptions = {},
): Promise<TestResult | null> {
  const now = options.now ?? (() => new Date());
  const connection = await inSystem(db, (tx) => chatConnection(tx, connectionId, options.env ?? process.env));
  if (!connection) return null;
  const startedAt = now();
  const outcome = await callOnce(db, context, connection, TEST, options);
  const latencyMs = Math.max(0, now().getTime() - startedAt.getTime());
  const failure = "failure" in outcome && outcome.failure !== "INCOMPLETE" ? outcome.failure : null;
  await inSystem(db, (tx) =>
    tx
      .update(aiConnections)
      .set({ lastTestAt: startedAt, lastTestLatencyMs: latencyMs, lastTestError: failure })
      .where(eq(aiConnections.id, connectionId)),
  );
  return { failure, latencyMs };
}
