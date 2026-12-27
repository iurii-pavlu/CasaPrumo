"use client";

import { useTranslations } from "next-intl";
import { Eye } from "lucide-react";
import { moduleAccess, type ShellPage } from "@/lib/permissions";
import { useDemoRole } from "./demo-role";
import { useSignedInViewer } from "./viewer-context";

/**
 * May the person looking change `page`? A signed-in person follows the stored
 * role matrix (the owner may have narrowed a module to view only, B-12c); the
 * demo follows the role's defaults (PLANNER_DEV §4). The server refuses the
 * same changes anyway (`authorize(module, "edit")`); this only keeps the
 * screen from offering them.
 */
export function useCanEdit(page: ShellPage): boolean {
  const signedIn = useSignedInViewer();
  const [role] = useDemoRole();
  if (signedIn?.edits) return signedIn.edits.includes(page);
  return moduleAccess(role, page).edit;
}

/**
 * One line at the top of a screen the owner narrowed to view only for this
 * person, so missing buttons do not look like a fault. Nothing for a role that
 * never changes the module.
 */
export function ReadOnlyNote({ page }: { page: ShellPage }) {
  const t = useTranslations("shell");
  const [role] = useDemoRole();
  const canEdit = useCanEdit(page);
  if (canEdit || !moduleAccess(role, page).edit) return null;
  return (
    <p
      role="note"
      className="flex items-center gap-2 rounded-lg bg-surface px-3 py-2 text-[13px] text-ink-soft"
      data-testid="read-only-note"
    >
      <Eye className="size-4 shrink-0" aria-hidden="true" />
      {t("readOnly")}
    </p>
  );
}
