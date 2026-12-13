"use client";

import { useLocale, useTranslations } from "next-intl";
import { Lock } from "lucide-react";
import { StatusChip, type StatusTone } from "@/components/blocks/status-chip";
import { networkColor, type PostStatus, type SocialNetworkId, type SocialPost } from "@/demo/social";
import type { Locale } from "@/i18n/config";
import { cn } from "@/lib/utils";
import { postTime } from "./logic";

const tone: Record<PostStatus, StatusTone> = { published: "green", scheduled: "amber", draft: "neutral" };

export function PostStatusChip({ status }: { status: PostStatus }) {
  const t = useTranslations("social.statuses");
  return <StatusChip tone={tone[status]}>{t(status)}</StatusChip>;
}

/** Brand-coloured dot; the network name always stands next to it in text. */
export function NetworkDot({ network, className }: { network: SocialNetworkId; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-block size-2.5 shrink-0 rounded-full", className)}
      style={{ backgroundColor: networkColor[network] }}
    />
  );
}

export function NetworkName({ network }: { network: SocialNetworkId }) {
  const t = useTranslations("social.networks");
  return (
    <span className="inline-flex items-center gap-1.5">
      <NetworkDot network={network} />
      {t(network)}
    </span>
  );
}

/**
 * Calendar chip: network colour on the left edge, time and short title;
 * drafts have a dashed border (docs/03_screens.md S-18).
 */
export function PostChip({ post, onOpen }: { post: SocialPost; onOpen: (post: SocialPost) => void }) {
  const t = useTranslations("social");
  const locale = useLocale() as Locale;
  const draft = post.status === "draft";
  return (
    <button
      type="button"
      onClick={() => onOpen(post)}
      data-testid="post-chip"
      data-status={post.status}
      data-network={post.network}
      aria-label={`${t(`networks.${post.network}`)} · ${postTime(post)} · ${post.title[locale]} · ${t(`statuses.${post.status}`)}`}
      className={cn(
        "flex w-full min-w-0 items-center gap-1 rounded-md border bg-card px-1.5 py-0.5 text-left text-[11px] leading-4 hover:bg-muted",
        draft ? "border-dashed border-ink-soft/60" : "border-border",
      )}
      style={{ borderLeftWidth: 3, borderLeftStyle: "solid", borderLeftColor: networkColor[post.network] }}
    >
      <span className="shrink-0 tabular-nums text-muted-foreground">{postTime(post)}</span>
      <span className={cn("truncate", draft && "text-muted-foreground italic")}>{post.title[locale]}</span>
      {post.privateOnly && <Lock aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />}
    </button>
  );
}
