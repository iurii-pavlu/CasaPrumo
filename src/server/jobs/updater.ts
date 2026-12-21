import { agentClient, readAgentEnv } from "@/server/updater/agent";
import { dailyUpdateCheck, syncUpdater } from "@/server/updater/service";
import type { JobDefinition } from "./types";

/**
 * BACKEND §18 (B-43b): every minute the updater agent's state, finished runs and
 * health go to the database (the screen, the journal, Telegram); without the
 * agent the row says it is not set up.
 */
export const updaterSync: JobDefinition = {
  name: "updater_sync",
  description: "Copies the updater agent's state and finished updates every minute",
  schedule: "* * * * *",
  // The next minute's run is the retry.
  retryLimit: 0,
  timeoutSeconds: 50,
  async run({ db }) {
    const result = await syncUpdater(db, agentClient(readAgentEnv(), 20_000));
    if (result.newRuns > 0)
      console.log(JSON.stringify({ level: "info", msg: "updater runs recorded", ...result }));
  },
};

/** BACKEND §18.1: the night check for a new release, told to the owner once per version. */
export const updaterDailyCheck: JobDefinition = {
  name: "updater_daily_check",
  description: "Asks GitHub for a new release at 04:30 and tells the owner once",
  schedule: "30 4 * * *",
  retryLimit: 2,
  retryDelaySeconds: 600,
  timeoutSeconds: 120,
  async run({ db }) {
    const result = await dailyUpdateCheck(db, agentClient(readAgentEnv(), 60_000));
    console.log(JSON.stringify({ level: "info", msg: "updater daily check", ...result }));
  },
};
