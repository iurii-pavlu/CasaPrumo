/**
 * Who is looking at a screen: the role, the person and, for a contractor, the
 * work they do. In Phase A the demo switcher picks the person; Phase B takes
 * the signed-in user. Data-layer access functions take a Viewer, so a screen
 * cannot ask for another person's rows (docs/BACKEND.md §7 row-level access).
 */
import { people as demoPeople } from "@/demo/company";
import type { ContractorWork, Person, Role } from "@/demo/types";
import type { ShellPage } from "./permissions";

export interface Viewer {
  role: Role;
  personId: string;
  /** Contractors only: ads, content or both (empty for other roles). */
  work: readonly ContractorWork[];
  /**
   * The modules this person may open, from the stored role matrix (B-12c):
   * set by the server for a signed-in person, so the dock follows the
   * owner's edits. Absent in the demo, where §4's defaults apply.
   */
  pages?: readonly ShellPage[];
  /**
   * The modules this person may change, from the stored role matrix: a
   * module the owner narrowed to view only is absent. Set by the server for
   * a signed-in person; absent in the demo, where §4's defaults apply.
   */
  edits?: readonly ShellPage[];
}

/**
 * The demo person behind a role. `personId` picks one of several people with
 * the same role (the ad and the content contractor); an unknown or mismatched
 * id falls back to the first person with the role.
 */
export function demoViewer(
  role: Role,
  personId?: string | null,
  people: readonly Person[] = demoPeople,
): Viewer {
  const person =
    people.find((p) => p.role === role && p.id === personId) ?? people.find((p) => p.role === role);
  return { role, personId: person?.id ?? role, work: person?.work ?? [] };
}
