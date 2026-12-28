import { homeNav, partnerPanelNav, sections, type SectionId } from "@/config/sections";
import type { ContractorWork, Role } from "@/demo/types";
import { canAccess, canOpenHome, canOpenPage, type ShellPage } from "@/lib/permissions";

export interface NavItem {
  id: SectionId | "partner-panel" | "home";
  color: string;
  icon: string;
}

/**
 * Dock and bottom-bar entries of a role, from the role matrix. Home comes first
 * for the owner and a manager (H-01). The contractor
 * starts with their panel; the owner's dock keeps the 11 sections of the
 * mockups and reaches the panel from Marketing. Social shows for a content
 * contractor only (`canOpenPage`). A signed-in person's `pages` come from
 * the stored matrix (B-12c), so a right the owner took away leaves the dock too.
 */
export function navItems(
  role: Role,
  work: readonly ContractorWork[] = [],
  pages?: readonly ShellPage[],
): NavItem[] {
  const can = (page: ShellPage) => (pages ? pages.includes(page) : canOpenPage(role, page, work));
  const home: NavItem[] = canOpenHome(role) && pages?.length !== 0 ? [homeNav] : [];
  const panel: NavItem[] =
    role === "contractor" && (pages ? pages.includes("partner-panel") : canAccess(role, "partner-panel"))
      ? [partnerPanelNav]
      : [];
  return [...home, ...panel, ...sections.filter((s) => can(s.id))];
}
