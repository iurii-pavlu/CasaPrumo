/**
 * What the Jobs screens read (B-06a): the week's jobs, the people they name
 * and the orders that are on the Orders board, loaded on the server from a
 * repository (`src/server/repositories`) and handed to the screen.
 */
import type { ScheduledJob } from "@/demo/jobs";
import type { Person } from "@/demo/types";

export interface JobsData {
  /** São Paulo date the map starts from (MAP-3). */
  today: string;
  jobs: readonly ScheduledJob[];
  /** Everyone a job names; installers are the rows of the week grid. */
  people: readonly Person[];
  /** Orders the Orders screen can open (`/orders?order=…`). */
  orderNumbers: readonly string[];
  /** "db" when the jobs come from the database: the review buttons save on the server (B-26b). */
  source?: "demo" | "db";
}
