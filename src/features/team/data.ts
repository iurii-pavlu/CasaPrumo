/**
 * What Team reads (B-06b): people with their person-card fields, pay models
 * and the tools they hold, loaded on the server from a repository (the demo
 * set or the database). Team settings (rankings, skill threshold) stay on
 * demo until B-06c moves Settings.
 */
import type { PayModel } from "@/demo/finance";
import type { ToolRecord } from "@/demo/stock";
import type { TeamMember } from "@/demo/team";
import type { Person } from "@/demo/types";

export interface TeamData {
  /** Everyone with an account; a member row names one of them. */
  people: readonly Person[];
  /** Person-card fields, in the order of the list. */
  members: readonly TeamMember[];
  payModels: readonly PayModel[];
  /** Tools with who holds them (or held them last). */
  tools: readonly ToolRecord[];
}
