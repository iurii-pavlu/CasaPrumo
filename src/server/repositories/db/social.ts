/**
 * Social for one reader (B-11, A-34b). Posts have no table before Phase D5,
 * so the set is the demo one until then; the cut happens on the server, so a
 * content contractor's browser never receives other people's posts, client
 * names on the media or the company's accounts and followers.
 */
import type { SocialData } from "@/features/social/data";
import type { RowScope } from "@/server/access/rows";

/** The company's calendar for the owner and the manager, own posts for a contractor, nothing for anyone else. */
export function scopeSocialData(data: SocialData, scope: RowScope): SocialData {
  if (scope.role === "owner" || scope.role === "manager" || scope.role === "system") return data;
  const posts =
    scope.role === "contractor"
      ? data.posts.filter((p) => p.authorId !== undefined && p.authorId === scope.personId)
      : [];
  const used = new Set(posts.flatMap((p) => p.mediaIds));
  return {
    ...data,
    posts,
    // The label names the client: a contractor sees the clip, never whose home it is.
    media: data.media.filter((m) => used.has(m.id)).map((m) => ({ ...m, label: { ru: "", "pt-BR": "" } })),
    accounts: [],
    followerWeeks: [],
  };
}
