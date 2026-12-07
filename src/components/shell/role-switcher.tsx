"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { homeFor, roles } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { useDemoRole } from "./demo-role";

/** Demo role switcher (no auth in Phase A): see the app as each role sees it. */
export function RoleSwitcher({ className, onSwitched }: { className?: string; onSwitched?: () => void }) {
  const t = useTranslations("shell");
  const router = useRouter();
  const [current, setRole] = useDemoRole();
  return (
    <div role="group" aria-label={t("roleSwitcher")} className={cn("flex flex-col gap-1", className)}>
      <span className="px-3 pt-1 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
        {t("roleSwitcher")}
      </span>
      {roles.map((role) => {
        const active = role === current;
        return (
          <button
            key={role}
            type="button"
            aria-pressed={active}
            onClick={() => {
              setRole(role);
              onSwitched?.();
              router.push(homeFor(role));
            }}
            className={cn(
              "flex min-h-11 items-center rounded-md px-3 text-left text-sm normal-case tracking-normal",
              active ? "bg-accent-soft font-semibold text-ink" : "text-ink hover:bg-surface",
            )}
          >
            {t(`roles.${role}`)}
          </button>
        );
      })}
    </div>
  );
}
