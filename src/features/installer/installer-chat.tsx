"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Send, X } from "lucide-react";
import { useDemoChat } from "@/components/common/use-demo-chat";
import { installerProfile } from "@/demo/installer";
import { topicFor, type AssistantTopic } from "./assistant-topics";
import { useWorkday } from "./workday-context";
import { cn } from "@/lib/utils";

/** Work-only assistant as a bottom sheet (docs/mockups/WorkshopChat.dc.html). Canned answers. */
export function InstallerChat({ onClose }: { onClose: () => void }) {
  const t = useTranslations("installerChat");
  const { state } = useWorkday();
  const [draft, setDraft] = useState("");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  // The assistant runs on the demo set only (the shell hides it with the database).
  const target = installerProfile.monthlyTarget.target;
  const { messages, ask, used, limit, exhausted } = useDemoChat(
    [
      { id: 1, from: "user", lines: [t("demoQuestion1")] },
      { id: 2, from: "assistant", lines: [t("demoAnswer1a"), t("demoAnswer1b")], source: t("demoSource1") },
      { id: 3, from: "user", lines: [t("demoQuestion2")] },
      { id: 4, from: "assistant", lines: [t("offTopic")], tone: "notice" },
    ],
    installerProfile.assistantQuota,
  );

  const left = Math.max(0, target - state.doneThisMonth);
  const answers: Record<AssistantTopic, { lines: string[]; tone?: "notice" }> = {
    tomorrow: { lines: [t("answerTomorrow")] },
    materials: { lines: [t("answerMaterials")] },
    target: { lines: [t("answerTarget", { done: state.doneThisMonth, target, left })] },
    offTopic: { lines: [t("offTopic")], tone: "notice" },
  };
  const chips = [
    { key: "chipTomorrow", topic: "tomorrow" },
    { key: "chipMaterials", topic: "materials" },
    { key: "chipTarget", topic: "target" },
  ] as const;

  return (
    <div className="absolute inset-0 z-40" role="dialog" aria-modal="true" aria-label={t("title")}>
      <button
        type="button"
        aria-label={t("close")}
        onClick={onClose}
        className="absolute inset-0 bg-[rgba(16,28,40,0.45)]"
      />
      <section className="absolute inset-x-0 bottom-0 flex h-[78%] flex-col rounded-t-[18px] bg-card text-sm">
        <div className="flex justify-center pt-2">
          <span className="h-1 w-10 rounded-full bg-[#C8D0D7]" />
        </div>
        <div className="flex items-start gap-2.5 border-b border-[#E6EAEE] px-4 pt-2.5 pb-3">
          <div className="flex flex-1 flex-col gap-0.5">
            <b className="text-base font-bold">{t("title")}</b>
            <span className="text-[12.5px] text-muted-foreground">{t("subtitle")}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("close")}
            className="flex size-10 shrink-0 items-center justify-center rounded-[10px] border border-[#D5DCE2]"
          >
            <X className="size-4 text-ink-soft" aria-hidden="true" />
          </button>
        </div>
        <div
          data-testid="assistant-messages"
          className="flex flex-1 flex-col gap-2.5 overflow-y-auto px-4 py-3.5"
        >
          {messages.map((m) => (
            <div
              key={m.id}
              className={cn(
                "flex flex-col gap-1.5 px-3 py-2.5",
                m.from === "user"
                  ? "max-w-[85%] self-end rounded-[14px_14px_4px_14px] bg-accent-soft"
                  : "max-w-[90%] self-start rounded-[14px_14px_14px_4px]",
                m.from === "assistant" &&
                  (m.tone === "notice" ? "bg-warning-soft text-[#5C3B00]" : "bg-surface"),
              )}
            >
              {m.lines.map((line, i) => (
                <span key={i}>{line}</span>
              ))}
              {m.source && <span className="text-xs text-muted-foreground">{m.source}</span>}
            </div>
          ))}
        </div>
        <div className="flex shrink-0 gap-1.5 overflow-x-auto px-4 pb-2.5">
          {chips.map((c) => (
            <button
              key={c.key}
              type="button"
              disabled={exhausted}
              onClick={() => ask(t(c.key), answers[c.topic])}
              className="min-h-11 shrink-0 rounded-full whitespace-nowrap border border-border-strong bg-card px-3 text-[13px]"
            >
              {t(c.key)}
            </button>
          ))}
        </div>
        <form
          className="flex gap-2 border-t border-[#E6EAEE] px-4 pt-2.5 pb-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            ask(draft, answers[topicFor(draft)]);
            setDraft("");
          }}
        >
          <input
            aria-label={t("inputLabel")}
            placeholder={t("inputPlaceholder")}
            value={draft}
            disabled={exhausted}
            onChange={(e) => setDraft(e.target.value)}
            className="min-w-0 flex-1 rounded-xl border border-border-strong px-3 py-2.5 text-base"
          />
          <button
            type="submit"
            aria-label={t("inputLabel")}
            disabled={exhausted}
            className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-primary text-white"
          >
            <Send className="size-[18px]" aria-hidden="true" />
          </button>
        </form>
        <span
          data-testid="assistant-quota"
          className="px-4 pb-3.5 text-center text-[11.5px] text-muted-foreground"
        >
          {t("quota", { used, limit })}
        </span>
      </section>
    </div>
  );
}
