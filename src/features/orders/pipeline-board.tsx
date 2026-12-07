"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { clients } from "@/demo/orders";
import { orderStatuses, type OrderStatus } from "@/demo/types";
import { cn } from "@/lib/utils";
import { collapsedPaid, type BoardOrder } from "./logic";
import { OrderCard } from "./order-card";

interface Props {
  /** Orders after the search filter. */
  orders: BoardOrder[];
  selected: string | null;
  desktop: boolean;
  onOpen: (number: string) => void;
  onDrop: (number: string, to: OrderStatus) => void;
}

const clientById = new Map(clients.map((c) => [c.id, c]));

/**
 * Six-column pipeline (S-04). Desktop: columns side by side, drag a card to
 * move it. Phone: a column selector with counts above one vertical list.
 */
export function PipelineBoard({ orders, selected, desktop, onOpen, onDrop }: Props) {
  const t = useTranslations("orders");
  const [mobileColumn, setMobileColumn] = useState<OrderStatus>("new_lead");
  const [paidExpanded, setPaidExpanded] = useState(false);
  const [dragOver, setDragOver] = useState<OrderStatus | null>(null);

  const byStatus = (s: OrderStatus) => orders.filter((o) => o.status === s);

  const column = (status: OrderStatus) => {
    const all = byStatus(status);
    const { shown, hidden } =
      status === "paid" ? collapsedPaid(all, paidExpanded) : { shown: all, hidden: 0 };
    return (
      <div role="list" aria-label={t(`status.${status}`)} className="flex flex-col gap-2">
        {shown.map((o) => (
          <OrderCard
            key={o.number}
            order={o}
            client={clientById.get(o.clientId)}
            selected={selected === o.number}
            draggable={desktop}
            onOpen={() => onOpen(o.number)}
          />
        ))}
        {hidden > 0 && (
          <button
            type="button"
            onClick={() => setPaidExpanded(true)}
            className="min-h-9 text-[13px] text-primary hover:underline"
          >
            {t("board.morePaid", { count: hidden })}
          </button>
        )}
        {all.length === 0 && <p className="px-1 text-xs text-muted-foreground">{t("board.emptyColumn")}</p>}
      </div>
    );
  };

  if (!desktop) {
    return (
      <div className="flex flex-col gap-3" data-testid="pipeline-mobile">
        <div
          role="group"
          aria-label={t("board.columnSelector")}
          className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1"
        >
          {orderStatuses.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={mobileColumn === s}
              onClick={() => setMobileColumn(s)}
              className={cn(
                "flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] whitespace-nowrap",
                mobileColumn === s
                  ? "border-ink bg-ink text-white"
                  : "border-[#D5DCE2] bg-card text-ink-soft",
              )}
            >
              {t(`status.${s}`)}
              <span className="font-semibold tabular-nums">{byStatus(s).length}</span>
            </button>
          ))}
        </div>
        {column(mobileColumn)}
      </div>
    );
  }

  return (
    <div
      className="grid auto-cols-[minmax(150px,1fr)] grid-flow-col gap-2.5 overflow-x-auto pb-2"
      data-testid="pipeline"
    >
      {orderStatuses.map((s) => (
        <section
          key={s}
          aria-label={t(`status.${s}`)}
          data-testid={`column-${s}`}
          onDragOver={(e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (dragOver !== s) setDragOver(s);
          }}
          onDragLeave={() => setDragOver((d) => (d === s ? null : d))}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(null);
            const number = e.dataTransfer.getData("text/plain");
            if (number) onDrop(number, s);
          }}
          className={cn(
            "flex min-h-40 flex-col gap-2 rounded-lg p-0.5 transition-colors",
            dragOver === s && "bg-accent-soft outline-2 outline-primary/40 outline-dashed",
          )}
        >
          <h3 className="flex justify-between px-0.5 text-[13px] font-semibold text-ink-soft">
            {t(`status.${s}`)}
            <span className="tabular-nums">{byStatus(s).length}</span>
          </h3>
          {column(s)}
        </section>
      ))}
    </div>
  );
}
