/**
 * The 11 dashboard sections in dock order (docs/PLANNER_DEV.md 3.1, 3.3).
 * Colours and icon paths come from docs/mockups/Main.dc.html.
 */
export const sectionIds = [
  "goals",
  "orders",
  "jobs",
  "finance",
  "team",
  "marketing",
  "metrics",
  "social",
  "partners",
  "mailing",
  "reports",
] as const;

export type SectionId = (typeof sectionIds)[number];

export interface SectionDef {
  id: SectionId;
  /** Background colour of the dock icon. */
  color: string;
  /** SVG path data, 24x24 viewBox, stroke icon. */
  icon: string;
}

export const sections: readonly SectionDef[] = [
  {
    id: "goals",
    color: "#3B6FD8",
    icon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2z",
  },
  { id: "orders", color: "#D9692A", icon: "M9 3h6v3H9zM7 4H5v17h14V4h-2M8 11h8M8 15h6" },
  {
    id: "jobs",
    color: "#5F6B76",
    icon: "M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17v3h3l5.3-5.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z",
  },
  {
    id: "finance",
    color: "#23895A",
    icon: "M12 4c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3zM4 7v5c0 1.7 3.6 3 8 3s8-1.3 8-3V7M4 12v5c0 1.7 3.6 3 8 3s8-1.3 8-3v-5",
  },
  {
    id: "team",
    color: "#8152C2",
    icon: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2 20c0-3.3 3.1-6 7-6s7 2.7 7 6M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14c2.4.7 4 2.9 4 6",
  },
  { id: "marketing", color: "#CC3F57", icon: "M3 20h18M6 16v-5M11 16V6M16 16v-8" },
  { id: "metrics", color: "#9B3F96", icon: "M3 12h4l3-8 4 16 3-8h4" },
  {
    id: "social",
    color: "#C98A12",
    icon: "M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.6 13.5l6.8 4M15.4 6.5l-6.8 4",
  },
  { id: "partners", color: "#178C99", icon: "M3 8h18v12H3zM8 8V5h8v3M3 13h18" },
  { id: "mailing", color: "#3F86BA", icon: "M22 2L11 13M22 2l-7 20-4-9-9-4z" },
  { id: "reports", color: "#4B5563", icon: "M6 3h9l4 4v14H6zM14 3v5h5M9 13h6M9 17h6" },
];

/**
 * Home (S-00, H-01), left of Goals: a summary made of the sections a person may
 * see, not a module of the role matrix (`canOpenHome`).
 */
export const homeNav = {
  id: "home",
  color: "#1F7A8C",
  icon: "M3 11l9-8 9 8M5 9.5V21h5v-6h4v6h5V9.5",
} as const;

/**
 * The contractor panel (S-25) in the dock and the bottom bar. Only the
 * contractor gets it there; the owner opens it from Marketing.
 */
export const partnerPanelNav = {
  id: "partner-panel",
  color: "#CC3F57",
  icon: "M3 20h18M6 16v-5M11 16V6M16 16v-8M15 4h5v5",
} as const;

/** Sections in the mobile bottom bar; the rest live under "More". */
export const mobileBarSections: readonly SectionId[] = ["goals", "orders", "jobs", "finance"];

export function isSectionId(value: string): value is SectionId {
  return (sectionIds as readonly string[]).includes(value);
}

export function getSection(id: SectionId): SectionDef {
  const section = sections.find((s) => s.id === id);
  if (!section) throw new Error(`Unknown section: ${id}`);
  return section;
}
