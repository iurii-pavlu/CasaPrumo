import { systemContext } from "@/server/audit";
import { dispatchReviewRequests } from "@/server/reviews/service";
import type { JobDefinition } from "./types";

/**
 * BACKEND §5 `review_request_dispatch` (B-26): every 15 minutes plans the
 * review request of a paid order that has none (the paying transaction could
 * not), and prepares the WhatsApp message of each request that is due, for
 * «Pedir avaliação». Nothing is sent by the app. One order that fails is
 * logged and taken again by the next run.
 */
export const reviewRequestDispatch: JobDefinition = {
  name: "review_request_dispatch",
  description: "Plans missing review requests of paid orders and prepares the message of those due",
  schedule: "*/15 * * * *",
  // The next run 15 minutes later covers the same requests: no retry.
  retryLimit: 0,
  timeoutSeconds: 600,
  async run({ db }) {
    const result = await dispatchReviewRequests(db, systemContext("job"));
    const level = result.failed > 0 || result.waitingForLink > 0 ? "warn" : "info";
    (level === "warn" ? console.warn : console.log)(
      JSON.stringify({ level, msg: "review request dispatch", ...result }),
    );
  },
};
