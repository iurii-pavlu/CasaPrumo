"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";

interface ChatState {
  open: boolean;
  /** Question to ask right away, set by a "Discuss with AI" action. */
  pending: string | null;
  toggle: () => void;
  close: () => void;
  /** Opens the panel and asks about a number or row. */
  discuss: (topic: string) => void;
  consumePending: () => string | null;
}

const ChatContext = createContext<ChatState | null>(null);

export function ChatProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const toggle = useCallback(() => setOpen((o) => !o), []);
  const close = useCallback(() => setOpen(false), []);
  const discuss = useCallback((topic: string) => {
    setPending(topic);
    setOpen(true);
  }, []);
  const consumePending = useCallback(() => {
    const value = pending;
    setPending(null);
    return value;
  }, [pending]);
  const value = useMemo(
    () => ({ open, pending, toggle, close, discuss, consumePending }),
    [open, pending, toggle, close, discuss, consumePending],
  );
  return <ChatContext value={value}>{children}</ChatContext>;
}

/** The shell's AI chat. `discuss(topic)` is the "Discuss with AI" action helper for screens. */
export function useChat(): ChatState {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error("useChat must be used inside ChatProvider");
  return ctx;
}
