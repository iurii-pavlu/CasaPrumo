/**
 * What Social reads (B-06c), loaded on the server from a repository and handed
 * to the screen. Posts, media, accounts and followers have no tables before
 * Phase D5 (social publishing), so both sources serve the demo set until
 * then; only the source switch moves here now.
 */
import type { marketingPeriod } from "@/demo/marketing";
import type { followerWeeks, SocialAccount, SocialMedia, SocialPost } from "@/demo/social";

export interface SocialData {
  posts: readonly SocialPost[];
  /** Photos and clips from jobs the composer can attach. */
  media: readonly SocialMedia[];
  accounts: readonly SocialAccount[];
  followerWeeks: typeof followerWeeks;
  /** Month the calendar opens on, "2026-12". */
  calendarStart: string;
  /** The week the stats tab sums (the same week as Marketing). */
  period: typeof marketingPeriod;
}
