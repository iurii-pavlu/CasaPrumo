"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { SignOutButton } from "@/features/auth/sign-out-button";
import { cn } from "@/lib/utils";
import { RoleSwitcher } from "./role-switcher";
import { useSignedInViewer } from "./viewer-context";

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
  const tAccount = useTranslations("account");
  const [rolesOpen, setRolesOpen] = useState(false);
  // The demo picker is for the prototype only (B-10).
  const demo = useSignedInViewer() === null;
  const item = "inline-flex min-h-8 items-center uppercase hover:text-ink";
  return (
    <footer className="relative hidden flex-wrap justify-between gap-x-4 gap-y-2 border-t border-[#D5DCE2] bg-white/55 px-6 py-2 text-[11.5px] font-semibold tracking-[0.04em] text-ink-soft md:flex">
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
        {demo && (
          <button
            type="button"
            className={item}
            aria-expanded={rolesOpen}
            onClick={() => setRolesOpen((o) => !o)}
            data-testid="demo-menu-button"
          >
            {t("demoData")}
          </button>
        )}
        <button type="button" className={item} onClick={onClose}>
          {t("footerClose")}
        </button>
        <Link href="/account" className={item} data-testid="account-link">
          {tAccount("link")}
        </Link>
        <SignOutButton className={item} />
      </span>
      {demo && rolesOpen && (
        <div className="absolute right-6 bottom-11 z-20 w-60 rounded-xl border border-border bg-card p-2 shadow-xl">
          <RoleSwitcher onSwitched={() => setRolesOpen(false)} />
        </div>
      )}
    </footer>
  );
}
