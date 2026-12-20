import { dispatchNotifications } from "@/server/notifications/dispatch";
import { resolveTelegramClient } from "@/server/telegram";
import type { JobDefinition } from "./types";

/**
 * BACKEND §5 `notification_dispatch` (B-32a): every minute sends the queued
 * notifications that are due, by the rules (§16.3). Not retried: the next run,
 * a minute later, takes what is left; a failed send waits in the queue with its
 * own back-off.
 */
export const notificationDispatch: JobDefinition = {
  name: "notification_dispatch",
  description: "Sends due notifications through Telegram by the rules (quiet hours, digests, urgent)",
  schedule: "* * * * *",
  retryLimit: 0,
  timeoutSeconds: 55,
  async run({ db }) {
    const { client, source } = await resolveTelegramClient(db);
    const result = await dispatchNotifications(db, client, {
      providerName: source === "mock" ? "mock" : "telegram",
    });
    if (result.sent + result.skipped + result.retrying + result.failed > 0)
      console.log(
        JSON.stringify({ level: result.failed > 0 ? "warn" : "info", msg: "notifications", ...result }),
      );
  },
};
