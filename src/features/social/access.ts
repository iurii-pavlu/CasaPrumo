/**
 * What one person reads in Social (S-18). The only way the screen gets its
 * posts, media and accounts: the owner and the manager read the company's
 * calendar; a content contractor reads only the posts they made (A-34b,
 * docs/03_screens.md §8 "content contractor: own posts"), with no client
 * names on the media and no company accounts or followers; everyone else
 * gets nothing. Phase B repeats the filter in the repository layer and in
 * Postgres RLS (docs/BACKEND.md §7 row-level access).
 */
import {
  socialAccounts as demoAccounts,
  socialMedia as demoMedia,
  type MediaKind,
  type SocialAccount,
  type SocialMedia,
  type SocialPost,
} from "@/demo/social";
import type { LocalizedText } from "@/demo/types";
import { accessScope, canOpenPage } from "@/lib/permissions";
import type { Viewer } from "@/lib/viewer";
import { canComposePosts } from "./logic";

/** A photo or clip as the viewer sees it; `label` (it names the client) is null for a contractor. */
export interface SocialMediaView {
  id: string;
  kind: MediaKind;
  orderNumber: string;
  label: LocalizedText | null;
}

export interface SocialView {
  /** "company": the whole calendar; "ownPosts": a content contractor's posts only. */
  scope: "company" | "ownPosts";
  posts: SocialPost[];
  media: SocialMediaView[];
  /** Company accounts with followers; null for a contractor (company figures). */
  accounts: readonly SocialAccount[] | null;
  canCompose: boolean;
}

interface Sources {
  media: readonly SocialMedia[];
  accounts: readonly SocialAccount[];
}

const demoSources: Sources = { media: demoMedia, accounts: demoAccounts };

/**
 * Social for the viewer, or null when they may not open it (installer,
 * accountant, an ad contractor). `posts` is the seed plus this browser's
 * drafts (`useSocialPosts`).
 */
export function socialFor(
  viewer: Viewer,
  posts: readonly SocialPost[],
  sources: Sources = demoSources,
): SocialView | null {
  if (!canOpenPage(viewer.role, "social", viewer.work)) return null;
  if (accessScope(viewer.role, "social") === "ownPosts") {
    const own = posts.filter((p) => p.authorId !== undefined && p.authorId === viewer.personId);
    const used = new Set(own.flatMap((p) => p.mediaIds));
    return {
      scope: "ownPosts",
      posts: own,
      media: sources.media
        .filter((m) => used.has(m.id))
        .map((m) => ({ id: m.id, kind: m.kind, orderNumber: m.orderNumber, label: null })),
      accounts: null,
      canCompose: false,
    };
  }
  return {
    scope: "company",
    posts: [...posts],
    media: sources.media.map((m) => ({ id: m.id, kind: m.kind, orderNumber: m.orderNumber, label: m.label })),
    accounts: sources.accounts,
    canCompose: canComposePosts(viewer.role),
  };
}
