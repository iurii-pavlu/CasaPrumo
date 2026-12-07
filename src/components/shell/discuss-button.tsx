"use client";

import { useTranslations } from "next-intl";
import { MessageSquare } from "lucide-react";
import { cn } from "@/lib/utils";
import { useChat } from "./chat-context";

/**
 * "Discuss with AI" action for a number or a table row (docs/03_screens.md §1):
 * opens the chat panel with the topic as the question.
 */
export function DiscussButton({ topic, className }: { topic: string; className?: string }) {
  const t = useTranslations("ownerChat");
  const { discuss } = useChat();
  return (
    <button
      type="button"
      onClick={() => discuss(topic)}
      aria-label={t("discussAction", { topic })}
      title={t("discussAction", { topic })}
      className={cn(
        "inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-surface hover:text-ink",
        className,
      )}
    >
      <MessageSquare className="size-3.5" aria-hidden="true" />
      {t("discussShort")}
    </button>
  );
}
