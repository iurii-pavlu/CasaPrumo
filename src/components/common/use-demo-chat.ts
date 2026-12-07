"use client";

import { useState } from "react";

export interface ChatMessage {
  id: number;
  from: "user" | "assistant";
  /** Paragraphs of the message. */
  lines: string[];
  /** Optional source line under an assistant answer. */
  source?: string;
  tone?: "default" | "notice";
}

/**
 * Local chat state with canned answers. In Phase E this hook is replaced by
 * the agent API; the components stay the same.
 */
export function useDemoChat(initial: ChatMessage[], quota?: { used: number; limit: number }) {
  const [messages, setMessages] = useState(initial);
  const [used, setUsed] = useState(quota?.used ?? 0);
  const limit = quota?.limit ?? Infinity;
  const exhausted = used >= limit;

  const ask = (question: string, answer: Omit<ChatMessage, "id" | "from">) => {
    if (!question.trim() || exhausted) return;
    setMessages((prev) => [
      ...prev,
      { id: prev.length + 1, from: "user", lines: [question.trim()] },
      { id: prev.length + 2, from: "assistant", ...answer },
    ]);
    setUsed((u) => u + 1);
  };

  return { messages, ask, used, limit, exhausted };
}
