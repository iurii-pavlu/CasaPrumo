"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { people } from "@/demo/company";
import type { Role } from "@/demo/types";
import { homeFor, roles } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { useDemoRole, useDemoViewer } from "./demo-role";
import { useSignedInViewer } from "./viewer-context";

interface Entry {
  role: Role;
  /** Set where the role has several demo people (the ad and the content contractor). */
  personId?: string;
}

/** One entry per role, and one per contractor: each contractor sees a different panel. */
function entries(): Entry[] {
  return roles.flatMap((role): Entry[] => {
    const same = people.filter((p) => p.role === role);
    if (same.length < 2) return [{ role }];
    return same.map((p) => ({ role, personId: p.id }));
  });
}

/** Demo role switcher (no auth in Phase A): see the app as each role sees it. Gone once signed in (B-10). */
export function RoleSwitcher(props: { className?: string; onSwitched?: () => void }) {
  return useSignedInViewer() ? null : <DemoRoles {...props} />;
}

function DemoRoles({ className, onSwitched }: { className?: string; onSwitched?: () => void }) {
  const t = useTranslations("shell");
  const router = useRouter();
  const [current, setRole] = useDemoRole();
  const viewer = useDemoViewer();
  return (
    <div role="group" aria-label={t("roleSwitcher")} className={cn("flex flex-col gap-1", className)}>
      <span className="px-3 pt-1 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
        {t("roleSwitcher")}
      </span>
      {entries().map(({ role, personId }) => {
        const active = role === current && (!personId || personId === viewer.personId);
        const person = people.find((p) => p.id === personId);
        const label = person?.work?.length
          ? `${t(`roles.${role}`)} · ${person.work.map((w) => t(`contractorWork.${w}`)).join(", ")}`
          : t(`roles.${role}`);
        return (
          <button
            key={personId ?? role}
            type="button"
            aria-pressed={active}
            onClick={() => {
              setRole(role, personId);
              onSwitched?.();
              router.push(homeFor(role));
            }}
            className={cn(
              "flex min-h-11 items-center rounded-md px-3 text-left text-sm normal-case tracking-normal",
              active ? "bg-accent-soft font-semibold text-ink" : "text-ink hover:bg-surface",
            )}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
