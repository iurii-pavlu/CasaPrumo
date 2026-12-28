"use client";

import { useLocale, useTranslations } from "next-intl";
import { EventCard } from "@/components/blocks/event-card";
import type { MarketingEvent } from "@/demo/marketing";
import type { Locale } from "@/i18n/config";
import { formatClock, formatDayMonth, localDateOf } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { ofCity } from "./data";
import { eventHref, type LiveEvent, type MarketingFeed } from "./events";
import type { CityFilter } from "./logic";

const demoAction = {
  lead: "openLead",
  pix: "openOrder",
  risk: "prepareReviewRequests",
  review: "openReview",
  complaint: "writeWhatsapp",
} as const;

interface Props {
  feed: MarketingFeed;
  city: CityFilter;
  /** The demo's records open in a drawer of the screen. */
  onOpenDemo: (event: MarketingEvent) => void;
  /** «Открыть кампании»: the tab beside the feed. */
  onOpenCampaigns: () => void;
}

/** One event of the database in words, with the one page or tab it opens. */
function LiveEventCard({ event: e, onOpenCampaigns }: { event: LiveEvent; onOpenCampaigns: () => void }) {
  const t = useTranslations("marketing.feed");
  const tActions = useTranslations("marketing.actions");
  const locale = useLocale() as Locale;
  const href = eventHref(e);
  const when = formatDayMonth(e.date);

  if (e.type === "risk") {
    const reviews = e.metric === "five_star_reviews";
    return (
      <EventCard
        type="risk"
        when={when}
        text={t("risk", { label: e.label[locale], current: e.current, target: e.target })}
        detail={t(reviews ? "reviewsPace" : "leadsPace", { count: e.perWeek })}
        action={
          reviews
            ? { label: tActions("prepareReviewRequests"), href: href ?? undefined }
            : { label: tActions("openCampaigns"), onClick: onOpenCampaigns }
        }
      />
    );
  }

  const client = e.client ?? t("noName");
  // "Marcos, Vila Nova — карниз в нишу", without the parts that are not known.
  const about = (who: string) => (e.title ? `${who} — ${e.title}` : who);
  switch (e.type) {
    case "lead":
      return (
        <EventCard
          type="lead"
          when={when}
          text={e.noPhoneYet ? t("botLead") : about(e.district ? `${client}, ${e.district}` : client)}
          detail={e.noPhoneYet ? t("botLeadHint") : e.source[locale]}
          action={href ? { label: tActions("openLead"), href } : undefined}
        />
      );
    case "paid":
      return (
        <EventCard
          type="paid"
          when={when}
          text={e.amountCents === null ? about(client) : `${formatMoney(e.amountCents)} · ${about(client)}`}
          detail={t(e.byHand ? "paidByHand" : "paidOrder", { order: e.order ?? "" })}
          action={href ? { label: tActions("openOrder"), href } : undefined}
        />
      );
    case "review":
      return (
        <EventCard
          type="review"
          when={when}
          text={e.client === null ? t("reviewNoName") : t("review", { client })}
          detail={e.title ? t("reviewOrder", { title: e.title }) : undefined}
          action={href ? { label: tActions("openOrder"), href } : undefined}
        />
      );
    case "complaint":
      return (
        <EventCard
          type="complaint"
          when={when}
          text={`${client}: ${e.description}`}
          detail={t(e.overdue ? "answerOverdue" : "answerBy", {
            date: formatDayMonth(localDateOf(e.dueAt)),
            time: formatClock(e.dueAt),
          })}
          action={href ? { label: tActions("openCase"), href } : undefined}
        />
      );
  }
}

/** Centre of S-16: what happened and needs one action, newest first. */
export function EventsFeed({ feed, city, onOpenDemo, onOpenCampaigns }: Props) {
  const t = useTranslations("marketing");
  const locale = useLocale() as Locale;
  const count = feed.events.filter((e) => ofCity(e.cityId, city)).length;
  return (
    <section
      className="flex min-w-0 flex-col gap-2.5"
      aria-labelledby="marketing-events"
      data-testid="marketing-events"
    >
      <h2 id="marketing-events" className="text-base font-bold">
        {t("events")}
      </h2>
      {feed.kind === "demo"
        ? feed.events
            .filter((e) => ofCity(e.cityId, city))
            .map((e) => (
              <EventCard
                key={e.id}
                type={e.type}
                when={formatDayMonth(e.date)}
                text={e.title[locale]}
                detail={e.detail[locale]}
                action={{ label: t(`actions.${demoAction[e.type]}`), onClick: () => onOpenDemo(e) }}
              />
            ))
        : feed.events
            .filter((e) => ofCity(e.cityId, city))
            .map((e) => (
              <LiveEventCard key={`${e.type}-${e.id}`} event={e} onOpenCampaigns={onOpenCampaigns} />
            ))}
      {count === 0 && <p className="text-sm text-muted-foreground">{t("feed.empty")}</p>}
      {feed.kind === "live" && feed.more && (
        <p className="text-xs text-muted-foreground">{t("feed.more", { count: feed.events.length })}</p>
      )}
    </section>
  );
}
