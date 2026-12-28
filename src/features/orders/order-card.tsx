"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { cities } from "@/demo/company";
import type { Client } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";
import { quoteHref, type BoardOrder } from "./logic";
import { useOrdersLookups } from "./orders-context";

interface Props {
  order: BoardOrder;
  client: Client | undefined;
  selected: boolean;
  draggable: boolean;
  onOpen: () => void;
}

/** Pipeline card (docs/03_screens.md §5): city code, client, job, R$, source or next step. */
export function OrderCard({ order, client, selected, draggable, onOpen }: Props) {
  const t = useTranslations("orders");
  const locale = useLocale() as Locale;
  const city = cities.find((c) => c.id === order.cityId);
  const { cardLines } = useOrdersLookups();
  const line = cardLines[order.number];
  const lost = order.status === "lost";
  const meta = lost && order.refusalReason ? t(`refusal.${order.refusalReason}`) : null;

  return (
    <div
      role="listitem"
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", order.number);
        e.dataTransfer.effectAllowed = "move";
      }}
      data-testid={`order-card-${order.number.slice(1)}`}
      className={cn(
        "rounded-[10px] border bg-card text-[13px] shadow-[0_1px_2px_rgba(16,28,40,0.06)]",
        selected ? "border-2 border-primary" : "border-[#DDE3E8]",
        lost && "bg-surface text-ink-soft",
        draggable && "cursor-grab active:cursor-grabbing",
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        aria-pressed={selected}
        aria-label={t("card.open", {
          client: client?.firstName ?? t("card.erasedClient"),
          number: order.number,
        })}
        className="flex min-h-11 w-full flex-col gap-0.5 p-2.5 text-left"
      >
        <span className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-bold tracking-[0.03em] text-primary">
            {city?.code}
            {client?.channel === "B2B" && " · B2B"}
          </span>
          {order.amountCents !== null && (
            <b className={cn("font-semibold tabular-nums", lost && "font-normal")}>
              {formatMoneyWhole(order.amountCents)}
            </b>
          )}
        </span>
        <b className="font-semibold">{client?.firstName ?? t("card.erasedClient")}</b>
        <span>{order.title[locale]}</span>
        <span
          className={cn("text-[11.5px] text-muted-foreground", line?.tone === "success" && "text-success")}
        >
          {meta ?? line?.text[locale] ?? order.source[locale]}
        </span>
      </button>
      {order.status === "new_lead" && (
        <Link
          href={quoteHref(order.number)}
          prefetch={false}
          className="-mt-1 flex min-h-8 items-center px-2.5 pb-1.5 text-[13px] font-semibold text-primary hover:underline"
        >
          {t("card.makeQuote")}
        </Link>
      )}
    </div>
  );
}
