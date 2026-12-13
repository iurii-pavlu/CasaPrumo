"use client";

import { useLocale, useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import type { SocialPost } from "@/demo/social";
import type { Locale } from "@/i18n/config";
import { formatDate } from "@/lib/dates";
import type { SocialMediaView } from "./access";
import { engagementPercent, postDate, postTime, statKeys } from "./logic";
import { NetworkName, PostStatusChip } from "./parts";

const number = new Intl.NumberFormat("pt-BR");

/**
 * A post from the calendar: text, media, status, network notes and its stats
 * once published. Media come from `socialFor`, so a contractor gets them
 * without the client's name.
 */
export function PostDrawer({
  post,
  media: allMedia,
  onClose,
}: {
  post: SocialPost | null;
  media: readonly SocialMediaView[];
  onClose: () => void;
}) {
  const t = useTranslations("social");
  const locale = useLocale() as Locale;
  const media = post ? allMedia.filter((m) => post.mediaIds.includes(m.id)) : [];
  const engagement = post?.stats ? engagementPercent(post.stats) : null;

  return (
    <Drawer
      open={post !== null}
      onOpenChange={(open) => !open && onClose()}
      title={post ? post.title[locale] : ""}
      description={
        post ? `${t(`networks.${post.network}`)} · ${formatDate(postDate(post))} ${postTime(post)}` : ""
      }
    >
      {post && (
        <div className="flex flex-col gap-3 text-[13px]" data-testid="post-drawer">
          <div className="flex flex-wrap items-center gap-2">
            <NetworkName network={post.network} />
            <PostStatusChip status={post.status} />
          </div>

          {post.privateOnly && (
            <p className="rounded-md bg-warning-soft px-3 py-2 text-warning" data-testid="post-private">
              {t("post.privateOnly")}
            </p>
          )}
          {post.network === "googleBusiness" && post.status !== "published" && (
            <p className="rounded-md bg-warning-soft px-3 py-2 text-warning" data-testid="post-manual">
              {t("post.manualGoogle")}
            </p>
          )}

          <section className="flex flex-col gap-1">
            <h3 className="text-xs font-semibold text-muted-foreground uppercase">{t("post.text")}</h3>
            <p className="rounded-md border border-border bg-muted/50 p-3 whitespace-pre-wrap" lang="pt-BR">
              {post.text}
            </p>
          </section>

          <section className="flex flex-col gap-1">
            <h3 className="text-xs font-semibold text-muted-foreground uppercase">{t("post.media")}</h3>
            {media.length === 0 ? (
              <p className="text-muted-foreground">{t("post.noMedia")}</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {media.map((m) => (
                  <li key={m.id}>
                    {t(`mediaKinds.${m.kind}`)}
                    {m.label ? ` · ${m.label[locale]}` : ""} · {m.orderNumber}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="flex flex-col gap-1">
            <h3 className="text-xs font-semibold text-muted-foreground uppercase">{t("post.stats")}</h3>
            {post.stats ? (
              <dl className="grid grid-cols-3 gap-2" data-testid="post-stats">
                {statKeys.map((key) => (
                  <div key={key} className="rounded-md border border-border p-2">
                    <dt className="text-[11px] text-muted-foreground">{t(`stats.columns.${key}`)}</dt>
                    <dd className="font-semibold tabular-nums">
                      {post.stats?.[key] === null ? "—" : number.format(post.stats?.[key] ?? 0)}
                    </dd>
                  </div>
                ))}
                <div className="col-span-3 text-xs text-muted-foreground">
                  {engagement === null
                    ? t("post.noEngagement")
                    : t("post.engagement", { percent: engagement })}
                </div>
              </dl>
            ) : (
              <p className="text-muted-foreground">{t("post.notPublished")}</p>
            )}
          </section>
        </div>
      )}
    </Drawer>
  );
}
