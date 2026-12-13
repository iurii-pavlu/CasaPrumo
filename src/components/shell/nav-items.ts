import { partnerPanelNav, sections, type SectionId } from "@/config/sections";
import type { ContractorWork, Role } from "@/demo/types";
import { canAccess, canOpenPage } from "@/lib/permissions";

export interface NavItem {
  id: SectionId | "partner-panel";
  color: string;
  icon: string;
}

/**
 * Dock and bottom-bar entries of a role, from the role matrix. The contractor
 * starts with their panel; the owner's dock keeps the 11 sections of the
 * mockups and reaches the panel from Marketing. Social shows for a content
 * contractor only (`canOpenPage`).
 */
export function navItems(role: Role, work: readonly ContractorWork[] = []): NavItem[] {
  const panel: NavItem[] = role === "contractor" && canAccess(role, "partner-panel") ? [partnerPanelNav] : [];
  return [...panel, ...sections.filter((s) => canOpenPage(role, s.id, work))];
}
