"use client";

import { usePathname } from "next/navigation";
import { isSectionId } from "@/config/sections";
import type { ShellPage } from "@/lib/permissions";

export type { ShellPage };

/** The section of the current URL; Goals when the path is unknown. */
export function useActiveSection(): ShellPage {
  const first = usePathname().split("/")[1] ?? "";
  if (first === "settings" || first === "partner-panel") return first;
  return isSectionId(first) ? first : "goals";
}
