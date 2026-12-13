import { partnerPanelNav, sections, type SectionId } from "@/config/sections";
import type { Role } from "@/demo/types";
import { canAccess } from "@/lib/permissions";

export interface NavItem {
  id: SectionId | "partner-panel";
  color: string;
  icon: string;
}

/**
 * Dock and bottom-bar entries of a role, from the role matrix. The contractor
 * starts with their panel; the owner's dock keeps the 11 sections of the
 * mockups and reaches the panel from Marketing.
 */
export function navItems(role: Role): NavItem[] {
  const panel: NavItem[] = role === "contractor" && canAccess(role, "partner-panel") ? [partnerPanelNav] : [];
  return [...panel, ...sections.filter((s) => canAccess(role, s.id))];
}
