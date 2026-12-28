"use client";

import { usePathname } from "next/navigation";
import { isSectionId } from "@/config/sections";
import type { ShellPage } from "@/lib/permissions";

export type { ShellPage };

/** A page of the shell, Home (H-01) included. */
export type ActivePage = ShellPage | "home";

/** The section of the current URL; Goals when the path is unknown. */
export function useActiveSection(): ActivePage {
  const first = usePathname().split("/")[1] ?? "";
  if (first === "home" || first === "settings" || first === "partner-panel") return first;
  return isSectionId(first) ? first : "goals";
}
