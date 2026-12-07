"use client";

import { usePathname } from "next/navigation";
import { isSectionId, type SectionId } from "@/config/sections";

export type ShellPage = SectionId | "settings";

/** The section of the current URL; Goals when the path is unknown. */
export function useActiveSection(): ShellPage {
  const first = usePathname().split("/")[1] ?? "";
  if (first === "settings") return "settings";
  return isSectionId(first) ? first : "goals";
}
