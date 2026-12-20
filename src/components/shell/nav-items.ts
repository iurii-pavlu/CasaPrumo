import { partnerPanelNav, sections, type SectionId } from "@/config/sections";
import type { ContractorWork, Role } from "@/demo/types";
import { canAccess, canOpenPage, type ShellPage } from "@/lib/permissions";

export interface NavItem {
  id: SectionId | "partner-panel";
  color: string;
  icon: string;
}

/**
 * Dock and bottom-bar entries of a role, from the role matrix. The contractor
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
  const panel: NavItem[] =
    role === "contractor" && (pages ? pages.includes("partner-panel") : canAccess(role, "partner-panel"))
      ? [partnerPanelNav]
      : [];
  return [...panel, ...sections.filter((s) => can(s.id))];
}
