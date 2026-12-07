"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Bot, Send, X } from "lucide-react";
import { useDemoChat } from "@/components/common/use-demo-chat";
import { company } from "@/demo/company";
import { cn } from "@/lib/utils";
import { useActiveSection } from "./use-active-section";

/** "Discuss the numbers" panel with canned demo answers (real agent in Phase E). */
export function OwnerChat({ onClose }: { onClose: () => void }) {
  const t = useTranslations("ownerChat");
  const tTitles = useTranslations("sectionTitles");
  const tCommon = useTranslations("common");
  const section = useActiveSection();
  const [draft, setDraft] = useState("");
  const { messages, ask } = useDemoChat([
    { id: 1, from: "user", lines: [t("demoQuestion")] },
    { id: 2, from: "assistant", lines: [t("demoAnswer1"), t("demoAnswer2")], source: t("demoSource") },
  ]);
  const prototypeAnswer = { lines: [t("prototypeReply")], tone: "notice" as const };

  return (
    <section
      aria-label={t("title")}
      className="fixed inset-x-2 bottom-20 z-40 flex max-h-[75vh] flex-col overflow-hidden rounded-[14px] border border-[#D5DCE2] bg-card text-[13px] shadow-[0_18px_48px_rgba(16,28,40,0.3)] md:inset-x-auto md:right-8 md:bottom-36 md:w-[380px]"
    >
      <div className="flex items-center gap-2.5 bg-shell px-3.5 py-3 text-white">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#3B6FD8]">
          <Bot className="size-4" aria-hidden="true" />
        </span>
        <div className="flex flex-1 flex-col">
          <b className="font-semibold">{t("title")}</b>
          <span className="text-[11.5px] text-shell-muted">{t("subtitle")}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={tCommon("close")}
          className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-[#5B6874]"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
      <div className="border-b border-[#E6EAEE] bg-surface px-3.5 py-2 text-xs text-ink-soft">
        {t("context", { section: tTitles(section), sprint: company.sprint.number, day: company.sprint.day })}
      </div>
      <div className="flex flex-1 flex-col gap-2.5 overflow-y-auto p-3.5">
        {messages.map((m) => (
          <div
            key={m.id}
            className={cn(
              "flex max-w-[90%] flex-col gap-2 px-3 py-2",
              m.from === "user"
                ? "self-end rounded-[12px_12px_4px_12px] bg-accent-soft"
                : "self-start rounded-[12px_12px_12px_4px]",
              m.from === "assistant" &&
                (m.tone === "notice" ? "bg-warning-soft text-[#5C3B00]" : "bg-surface"),
            )}
          >
            {m.lines.map((line, i) => (
              <span key={i}>{line}</span>
            ))}
            {m.source && <span className="text-[11.5px] text-muted-foreground">{m.source}</span>}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-1.5 px-3.5 pb-2.5">
        {(["chipForecast", "chipReviews"] as const).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => ask(t(key), prototypeAnswer)}
            className="min-h-8 rounded-full border border-border-strong bg-card px-2.5 text-xs"
          >
            {t(key)}
          </button>
        ))}
      </div>
      <form
        className="flex gap-2 border-t border-[#E6EAEE] p-3"
        onSubmit={(e) => {
          e.preventDefault();
          ask(draft, prototypeAnswer);
          setDraft("");
        }}
      >
        <input
          aria-label={t("inputLabel")}
          placeholder={t("inputPlaceholder")}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-border-strong px-3 py-2 text-base md:text-sm"
        />
        <button
          type="submit"
          aria-label={t("inputLabel")}
          className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary text-white"
        >
          <Send className="size-4" aria-hidden="true" />
        </button>
      </form>
    </section>
  );
}
