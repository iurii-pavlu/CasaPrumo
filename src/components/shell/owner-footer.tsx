"use client";

import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";

interface Props {
  plainView: boolean;
  onHelp: () => void;
  onToggleChat: () => void;
  onTogglePlainView: () => void;
  onClose: () => void;
}

/** Footer shortcuts (docs/03_screens.md §4.1). Each label is also a button. */
export function OwnerFooter({ plainView, onHelp, onToggleChat, onTogglePlainView, onClose }: Props) {
  const t = useTranslations("shell");
  const item = "inline-flex min-h-8 items-center uppercase hover:text-ink";
  return (
    <footer className="hidden flex-wrap justify-between gap-x-4 gap-y-2 border-t border-[#D5DCE2] bg-white/55 px-6 py-2 text-[11.5px] font-semibold tracking-[0.04em] text-ink-soft md:flex">
      <span className="flex flex-wrap items-center gap-5">
        <button type="button" className={item} onClick={onHelp}>
          {t("footerHelp")}
        </button>
        <button type="button" className={item} onClick={onToggleChat}>
          {t("footerChat")}
        </button>
        <button
          type="button"
          className={cn(item, plainView && "text-primary")}
          aria-pressed={plainView}
          onClick={onTogglePlainView}
        >
          {t("footerPlainView")}
        </button>
      </span>
      <span className="flex items-center gap-5">
        <span className={item}>{t("demoData")}</span>
        <button type="button" className={item} onClick={onClose}>
          {t("footerClose")}
        </button>
      </span>
    </footer>
  );
}
